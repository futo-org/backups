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
    try {
      await this.discord.sendMessage(interaction.channelId, {
        content:
          '**FUTO Backups storage offer**\n\nCheck your eligibility and review the current terms privately before claiming.',
        allowedMentions: { parse: [] },
        components: [button(`${ComponentId.ClaimStorage}:${id.data}`, 'Check eligibility')],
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

  private confirmation(
    id: string,
    result: Awaited<ReturnType<YuccaApiRepository['previewStorageOffer']>>,
    changed = false,
  ): Reply {
    if (result.status !== 'available') {
      return { content: messages[result.status], components: [] };
    }
    return {
      content: [
        changed ? '**This offer changed. Please review the new terms before confirming.**' : null,
        result.thankYou ? 'Thank you for supporting FUTO Backups!' : null,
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
      components: [
        button(`${ComponentId.ConfirmStorage}:${id}:${result.userId}:${result.revision}`, 'Confirm and claim'),
      ],
    };
  }

  async preview(interaction: ButtonInteraction, startLinkFlow: LinkFlow) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const [, id] = interaction.customId.split(':');
    const check = async () =>
      this.api.previewStorageOffer(id, interaction.user.id, await this.discord.storageRoleIds(interaction.user.id));
    const preview = await check();
    if (preview.status === 'link_required') {
      return startLinkFlow(async () => this.confirmation(id, await check()));
    }
    await interaction.editReply(this.confirmation(id, preview));
  }

  async claim(interaction: ButtonInteraction) {
    await interaction.deferUpdate();
    await interaction.editReply({ content: 'Claiming your storage…', components: [] });
    const [, id, expectedUserId, version = '1'] = interaction.customId.split(':');
    const roleIds = await this.discord.storageRoleIds(interaction.user.id);
    const result = await this.api.claimStorageOffer(id, interaction.user.id, roleIds, expectedUserId, Number(version));
    if (result.status === 'offer_changed') {
      const preview = await this.api.previewStorageOffer(id, interaction.user.id, roleIds);
      if (preview.status === 'available' && preview.userId !== expectedUserId) {
        await interaction.editReply({ content: messages.link_changed, components: [] });
        return;
      }
      await interaction.editReply(this.confirmation(id, preview, true));
      return;
    }
    await interaction.editReply({ content: messages[result.status], components: [] });
  }
}
