import { Injectable } from '@nestjs/common';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChannelType,
  ChatInputCommandInteraction,
  DiscordAPIError,
  MessageFlags,
} from 'discord.js';
import { ComponentId } from 'src/enum.js';
import { DiscordRepository } from 'src/repositories/discord.repository.js';
import { YuccaApiRepository } from 'src/repositories/yuccaApi.repository.js';
import { isStaff } from 'src/utils/staff.js';
import { z } from 'zod';

const messages = {
  not_found: 'No offer has that ID. Copy the ID from Discord offers in admin.',
  already_granted: 'This offer has already been applied to your linked FUTO Backups account.',
  closed: 'This storage offer has closed or expired.',
  ineligible:
    'This offer is only available to selected Discord members. If you think you qualify, please contact support.',
  disabled: 'Your linked account is disabled. Please contact support.',
  already_claimed: 'This Discord or FUTO Backups account has already claimed this offer.',
  link_required: 'Your account is no longer linked. Start again from the original offer.',
  link_changed: 'Your linked account has changed. Start again from the original offer to confirm the new account.',
  claimed: 'Your storage allowance has been added to your FUTO Backups account.',
};

const button = (id: string, label: string) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(ButtonStyle.Primary),
  );

type Reply = { content: string; components: ActionRowBuilder<ButtonBuilder>[] };
type LinkFlow = (onLinked: () => Promise<Reply>) => Promise<void>;

@Injectable()
export class StorageOfferService {
  constructor(
    private readonly discord: DiscordRepository,
    private readonly api: YuccaApiRepository,
  ) {}

  async post(interaction: ChatInputCommandInteraction) {
    if (!isStaff(interaction)) {
      await interaction.reply({ content: 'Only staff can post storage offers.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (interaction.channel?.type !== ChannelType.GuildText) {
      await interaction.editReply({
        content: 'Run this command in the text channel where the claim button should appear.',
      });
      return;
    }
    const id = z.uuid().safeParse(interaction.options.getString('offer', true).trim());
    if (!id.success) {
      await interaction.editReply({ content: 'Copy the offer ID from Free storage in admin.' });
      return;
    }
    const offer = await this.api.getStorageOffer(id.data);
    if (offer.status !== 'open') {
      await interaction.editReply({ content: messages[offer.status] });
      return;
    }
    const title = offer.thankYou ? 'A little thank you from FUTO Backups' : 'FUTO Backups storage offer';
    try {
      await this.discord.sendMessage(interaction.channelId, {
        content: [
          `**${title}**`,
          `Eligible members can claim **${offer.allowance}**.`,
          offer.terms,
          offer.expires,
          'Confirm your account privately using the button below.',
        ].join('\n\n'),
        allowedMentions: { parse: [] },
        components: [
          button(
            `${ComponentId.ClaimStorage}:${id.data}`,
            offer.keepMinimum ? 'Claim extra storage' : 'Claim free storage',
          ),
        ],
      });
    } catch (error) {
      if (error instanceof DiscordAPIError && error.status === 403) {
        await interaction.editReply({
          content: 'I cannot post here. Check the bot’s View Channel and Send Messages permissions.',
        });
        return;
      }
      throw error;
    }
    await interaction.editReply({ content: 'Storage offer posted.' });
  }

  async preview(interaction: ButtonInteraction, startLinkFlow: LinkFlow) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const [, id] = interaction.customId.split(':');
    const check = async () =>
      this.api.previewStorageOffer(id, interaction.user.id, await this.discord.storageRoleIds(interaction.user.id));
    const confirmation = (result: Awaited<ReturnType<typeof check>>): Reply => {
      if (result.status !== 'available') {
        return { content: messages[result.status], components: [] };
      }
      return {
        content: [
          `Apply **${result.allowance}** to \`${result.account.replaceAll('`', '')}\`?`,
          result.familyNotice,
          result.terms,
          result.expires,
          result.note,
          'If this is the wrong account, contact support before confirming.',
          'To limit each offer to one claim per account, we keep your Discord ID and claim date even if you delete your Backups account.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        components: [button(`${ComponentId.ConfirmStorage}:${id}:${result.userId}`, 'Confirm and claim')],
      };
    };
    const preview = await check();
    if (preview.status === 'link_required') {
      return startLinkFlow(async () => confirmation(await check()));
    }
    await interaction.editReply(confirmation(preview));
  }

  async claim(interaction: ButtonInteraction) {
    await interaction.deferUpdate();
    await interaction.editReply({ content: 'Claiming your storage…', components: [] });
    const [, id, expectedUserId] = interaction.customId.split(':');
    const roleIds = await this.discord.storageRoleIds(interaction.user.id);
    const result = await this.api.claimStorageOffer(id, interaction.user.id, roleIds, expectedUserId);
    await interaction.editReply({ content: messages[result.status], components: [] });
  }
}
