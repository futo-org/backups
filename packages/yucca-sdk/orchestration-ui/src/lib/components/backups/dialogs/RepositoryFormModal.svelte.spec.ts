import { sdk } from '$lib';
import {
  futoBackupsGetBackends,
  futoBackupsUpdateRepository,
  type RepositoryCreateResponseDto,
} from '$lib/fetch-client';
import { options } from '$lib/options';
import { configureYucca } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { repositoryKeys } from '$lib/services/repository.service';
import { modalManager } from '@immich/ui';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import ConfigureRepositoryModal from './ConfigureRepositoryModal.svelte';
import CreateRepositoryModal from './CreateRepositoryModal.svelte';

vi.mock('$lib/fetch-client', { spy: true });

vi.mock('$lib', () => ({
  sdk: {
    futoBackupsCreateRepository: vi.fn(),
    futoBackupsUpdateRepository: vi.fn(),
  },
}));

const nameInput = () =>
  page.getByRole('textbox', { name: 'Name', exact: true });
const saveButton = () =>
  page.getByRole('button', { name: 'Save', exact: true });

const pickPaths = async (paths: string[]) => {
  vi.spyOn(modalManager, 'show').mockImplementation((...args) => {
    const props = args[1] as unknown as { onSubmit: (next: string[]) => void };
    props.onSubmit(paths);
    return Promise.resolve(undefined as never);
  });
  await page.getByRole('button', { name: 'Add first path' }).click();
};

const chooseRetention = async (option: string) => {
  await page.getByRole('button', { name: 'Delete old backups' }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
};

const submitDraft = async () => {
  await nameInput().fill('Photos');
  await pickPaths(['/photos']);
  await saveButton().click();
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(sdk.futoBackupsCreateRepository)
    .mockReset()
    .mockResolvedValue({ repository: { id: 'new' } } as never);
  vi.mocked(sdk.futoBackupsUpdateRepository).mockReset();
  queryClient.clear();
  configureYucca({ api: 'orchestrator', language: 'en' });
  options.advanced.set(false);
  vi.mocked(futoBackupsGetBackends).mockResolvedValue({ backends: [] });
  vi.spyOn(modalManager, 'open').mockResolvedValue(undefined as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('cancels a draft with selected paths without creating a repository', async () => {
  const onClose = vi.fn();
  await render(CreateRepositoryModal, { onClose });
  await nameInput().fill('Photos');
  await pickPaths(['/photos']);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(onClose).toHaveBeenCalledOnce();
  expect(sdk.futoBackupsCreateRepository).not.toHaveBeenCalled();
});

it('requires paths before creating a backup', async () => {
  await render(CreateRepositoryModal, { onClose: vi.fn() });
  await nameInput().fill('Photos');
  await saveButton().click();
  expect(sdk.futoBackupsCreateRepository).not.toHaveBeenCalled();
  await expect
    .element(page.getByRole('alert'))
    .toHaveTextContent('Select at least one backup path');
});

it('requires a name before creating a backup', async () => {
  await render(CreateRepositoryModal, { onClose: vi.fn() });
  await pickPaths(['/photos']);
  await saveButton().click();
  await expect.element(nameInput()).toBeInvalid();
  await expect
    .element(page.getByRole('alert'))
    .toHaveTextContent('Enter a name for this backup');
  expect(sdk.futoBackupsCreateRepository).not.toHaveBeenCalled();
});

it('rejects a whitespace-only name before creating anything', async () => {
  await render(CreateRepositoryModal, { onClose: vi.fn() });
  await nameInput().fill('   ');
  await pickPaths(['/photos']);
  await saveButton().click();
  await expect
    .element(page.getByRole('alert'))
    .toHaveTextContent('Enter a name for this backup');
  expect(sdk.futoBackupsCreateRepository).not.toHaveBeenCalled();
});

it('creates with the selected paths and WORM in one request without opening configuration', async () => {
  const onClose = vi.fn();
  queryClient.setQueryData(repositoryKeys.all, []);
  await render(CreateRepositoryModal, { onClose });
  await page.getByRole('checkbox', { name: 'Write once (WORM)' }).click();
  await submitDraft();
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(sdk.futoBackupsCreateRepository).toHaveBeenCalledExactlyOnceWith({
    name: 'Photos',
    worm: true,
    paths: ['/photos'],
    excludePaths: [],
    excludePatterns: [],
    retentionPolicy: null,
  });
  expect(sdk.futoBackupsUpdateRepository).not.toHaveBeenCalled();
  expect(modalManager.open).not.toHaveBeenCalled();
  expect(modalManager.show).toHaveBeenCalledOnce();
  expect(queryClient.getQueryState(repositoryKeys.all)?.isInvalidated).toBe(
    true,
  );
});

it('keeps 60 days of backups unless another retention is chosen', async () => {
  await render(CreateRepositoryModal, { onClose: vi.fn() });
  await submitDraft();
  await vi.waitFor(() =>
    expect(sdk.futoBackupsCreateRepository).toHaveBeenCalledWith(
      expect.objectContaining({ retentionPolicy: { keepWithin: '60d' } }),
    ),
  );
});

it('creates with the chosen retention policy', async () => {
  await render(CreateRepositoryModal, { onClose: vi.fn() });
  await chooseRetention('Keep latest two backups');
  await submitDraft();
  await vi.waitFor(() =>
    expect(sdk.futoBackupsCreateRepository).toHaveBeenCalledWith(
      expect.objectContaining({ retentionPolicy: { keepLast: 2 } }),
    ),
  );
});

it('never prunes a write-once backup and offers to disable write-only', async () => {
  const onClose = vi.fn();
  vi.mocked(sdk.futoBackupsUpdateRepository).mockResolvedValue({
    repository: { id: 'local' },
  } as never);
  await render(ConfigureRepositoryModal, {
    repository: {
      id: 'local',
      name: 'Photos',
      worm: true,
      configuration: {
        paths: ['/photos'],
        retentionPolicy: { keepWithin: '60d' },
      },
    } as never,
    onClose,
  });
  await expect
    .element(page.getByRole('button', { name: 'Delete old backups' }))
    .toHaveTextContent('Never (keep all backups)');
  await expect
    .element(
      page.getByRole('button', { name: 'Disable write-only', exact: true }),
    )
    .toBeVisible();
  await saveButton().click();
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(sdk.futoBackupsUpdateRepository).toHaveBeenCalledWith(
    'local',
    expect.objectContaining({ retentionPolicy: null }),
  );
});

it('turns on write-once for an existing backup without a retention policy', async () => {
  const onClose = vi.fn();
  vi.mocked(sdk.futoBackupsUpdateRepository).mockResolvedValue({
    repository: { id: 'local' },
  } as never);
  await render(ConfigureRepositoryModal, {
    repository: {
      id: 'local',
      name: 'Photos',
      worm: false,
      backends: {
        primary: { id: 'yucca', type: 'yucca', online: true },
        secondary: [],
      },
      configuration: {
        paths: ['/photos'],
        retentionPolicy: { keepWithin: '30d' },
      },
    } as never,
    onClose,
  });
  await page.getByRole('checkbox', { name: 'Write once (WORM)' }).click();
  await expect
    .element(page.getByRole('button', { name: 'Delete old backups' }))
    .toHaveTextContent('Never (keep all backups)');
  await saveButton().click();
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(sdk.futoBackupsUpdateRepository).toHaveBeenCalledWith('local', {
    name: 'Photos',
    paths: ['/photos'],
    worm: true,
    excludePaths: [],
    excludePatterns: [],
    retentionPolicy: null,
    restoreOnly: false,
  });
});

it('does not offer write-once for a backup stored on a local disk', async () => {
  await render(ConfigureRepositoryModal, {
    repository: {
      id: 'local',
      name: 'Photos',
      worm: false,
      backends: {
        primary: { id: 'disk', type: 'local', online: true },
        secondary: [],
      },
      configuration: { paths: ['/photos'] },
    } as never,
    onClose: vi.fn(),
  });
  await expect
    .element(page.getByRole('checkbox', { name: 'Write once (WORM)' }))
    .not.toBeInTheDocument();
});

it('requires a path again after the last selected path is removed', async () => {
  await render(CreateRepositoryModal, { onClose: vi.fn() });
  await nameInput().fill('Photos');
  await pickPaths(['/photos']);
  await page
    .getByRole('button', { name: 'Remove /photos', exact: true })
    .click();
  await saveButton().click();
  await expect
    .element(page.getByRole('alert'))
    .toHaveTextContent('Select at least one backup path');
  expect(sdk.futoBackupsCreateRepository).not.toHaveBeenCalled();
});

it.each([
  ['a validation rejection', { status: 400 }],
  ['a server error', { status: 500 }],
  ['a lost connection', new TypeError('Failed to fetch')],
])('keeps the draft retryable after %s', async (_, failure) => {
  const onClose = vi.fn();
  vi.mocked(sdk.futoBackupsCreateRepository).mockRejectedValueOnce(failure);
  await render(CreateRepositoryModal, { onClose });
  await submitDraft();
  await expect.element(saveButton()).toBeEnabled();
  await expect.element(nameInput()).toHaveValue('Photos');
  expect(onClose).not.toHaveBeenCalled();
  await saveButton().click();
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(sdk.futoBackupsCreateRepository).toHaveBeenCalledTimes(2);
});

it('prevents changes while creation is pending', async () => {
  const onClose = vi.fn();
  const creation = Promise.withResolvers<RepositoryCreateResponseDto>();
  vi.mocked(sdk.futoBackupsCreateRepository).mockReturnValue(creation.promise);
  await render(CreateRepositoryModal, { onClose });
  await submitDraft();
  await expect.element(nameInput()).toBeDisabled();
  await expect.element(saveButton()).toBeDisabled();
  creation.resolve({ repository: { id: 'new' } } as never);
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(sdk.futoBackupsCreateRepository).toHaveBeenCalledOnce();
});

it('edits remote repositories without requiring local paths', async () => {
  const onClose = vi.fn();
  configureYucca({ api: 'customer', language: 'en' });
  const update = vi.mocked(futoBackupsUpdateRepository);
  update.mockResolvedValue({ repository: { id: 'remote' } } as never);
  await render(ConfigureRepositoryModal, {
    repository: { id: 'remote', name: 'Remote' } as never,
    onClose,
  });
  await nameInput().fill('Renamed');
  await saveButton().click();
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(update).toHaveBeenCalledWith('remote', { name: 'Renamed', paths: [] });
  expect(sdk.futoBackupsCreateRepository).not.toHaveBeenCalled();
  await expect
    .element(page.getByRole('button', { name: 'Add first path' }))
    .not.toBeInTheDocument();
});

it.each([{ paths: ['/photos'] }, { paths: [] }])(
  'preserves local paths $paths, exclusions and retention when renaming a configured backup',
  async ({ paths }) => {
    const onClose = vi.fn();
    vi.mocked(sdk.futoBackupsUpdateRepository).mockResolvedValue({
      repository: { id: 'local' },
    } as never);
    await render(ConfigureRepositoryModal, {
      repository: {
        id: 'local',
        name: 'Photos',
        configuration: {
          paths,
          excludePaths: ['/photos/cache'],
          excludePatterns: ['*.tmp'],
          retentionPolicy: { keepWithin: '30d' },
        },
      } as never,
      onClose,
    });
    await nameInput().fill('Pictures');
    await saveButton().click();
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(sdk.futoBackupsUpdateRepository).toHaveBeenCalledWith('local', {
      name: 'Pictures',
      paths,
      excludePaths: ['/photos/cache'],
      excludePatterns: ['*.tmp'],
      retentionPolicy: { keepWithin: '30d' },
      restoreOnly: false,
    });
    expect(sdk.futoBackupsCreateRepository).not.toHaveBeenCalled();
  },
);

it('makes a configured backup restore-only and hides what only backing up uses', async () => {
  const onClose = vi.fn();
  vi.mocked(sdk.futoBackupsUpdateRepository).mockResolvedValue({
    repository: { id: 'local' },
  } as never);
  await render(ConfigureRepositoryModal, {
    repository: {
      id: 'local',
      name: 'Photos',
      configuration: {
        paths: ['/photos'],
        retentionPolicy: { keepWithin: '30d' },
        restoreOnly: false,
      },
    } as never,
    onClose,
  });
  await page.getByRole('checkbox', { name: 'Restore only' }).click();
  await expect
    .element(page.getByRole('button', { name: 'Delete old backups' }))
    .not.toBeInTheDocument();
  await saveButton().click();
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(sdk.futoBackupsUpdateRepository).toHaveBeenCalledWith(
    'local',
    expect.objectContaining({ restoreOnly: true, paths: ['/photos'] }),
  );
});

it('does not offer restore-only when creating a backup', async () => {
  await render(CreateRepositoryModal, { onClose: vi.fn() });
  await expect
    .element(page.getByRole('checkbox', { name: 'Restore only' }))
    .not.toBeInTheDocument();
});

it('allows keyboard access to the backup options and path picker', async () => {
  await render(CreateRepositoryModal, { onClose: vi.fn() });
  await nameInput().click();
  await userEvent.tab();
  await expect
    .element(page.getByRole('checkbox', { name: 'Write once (WORM)' }))
    .toHaveFocus();
  await userEvent.tab();
  await expect
    .element(page.getByRole('button', { name: 'Add first path' }))
    .toHaveFocus();
});

it('keeps creation unsubmitted when the path picker is cancelled', async () => {
  await render(CreateRepositoryModal, { onClose: vi.fn() });
  await nameInput().fill('Photos');
  vi.spyOn(modalManager, 'show').mockResolvedValue(undefined as never);
  await page.getByRole('button', { name: 'Add first path' }).click();
  await saveButton().click();
  await expect
    .element(page.getByRole('alert'))
    .toHaveTextContent('Select at least one backup path');
  await expect.element(nameInput()).toHaveValue('Photos');
  expect(sdk.futoBackupsCreateRepository).not.toHaveBeenCalled();
});

const excludePatternInput = () =>
  page.getByRole('textbox', { name: 'Exclude pattern', exact: true });

it('creates with the excluded paths and patterns', async () => {
  await render(CreateRepositoryModal, { onClose: vi.fn() });
  await nameInput().fill('Home');
  await pickPaths(['/home']);
  vi.mocked(modalManager.show).mockImplementation((...args) => {
    const props = args[1] as unknown as { onSubmit: (next: string[]) => void };
    props.onSubmit(['/home/Downloads']);
    return Promise.resolve(undefined as never);
  });
  await page.getByRole('button', { name: 'Choose paths to exclude' }).click();
  await excludePatternInput().fill('node_modules');
  await userEvent.keyboard('{Enter}');
  await excludePatternInput().fill('*.tmp');
  await page.getByRole('button', { name: 'Add pattern', exact: true }).click();
  await page
    .getByRole('button', { name: 'Remove node_modules', exact: true })
    .click();
  await excludePatternInput().fill('.cache');
  await page.getByRole('button', { name: 'Add pattern', exact: true }).click();
  await saveButton().click();
  await vi.waitFor(() =>
    expect(sdk.futoBackupsCreateRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        paths: ['/home'],
        excludePaths: ['/home/Downloads'],
        excludePatterns: ['*.tmp', '.cache'],
      }),
    ),
  );
});

it('adds a pattern on Enter without submitting the form', async () => {
  await render(CreateRepositoryModal, { onClose: vi.fn() });
  await nameInput().fill('Home');
  await pickPaths(['/home']);
  await excludePatternInput().fill('node_modules');
  await userEvent.keyboard('{Enter}');
  await expect.element(excludePatternInput()).toHaveValue('');
  await expect
    .element(
      page.getByRole('button', { name: 'Remove node_modules', exact: true }),
    )
    .toBeVisible();
  expect(sdk.futoBackupsCreateRepository).not.toHaveBeenCalled();
});

it('keeps keyboard focus in the patterns after removing one', async () => {
  await render(CreateRepositoryModal, { onClose: vi.fn() });
  for (const pattern of ['node_modules', '*.tmp']) {
    await excludePatternInput().fill(pattern);
    await userEvent.keyboard('{Enter}');
  }

  await page
    .getByRole('button', { name: 'Remove node_modules', exact: true })
    .click();
  await expect
    .element(page.getByRole('button', { name: 'Remove *.tmp', exact: true }))
    .toHaveFocus();

  await page.getByRole('button', { name: 'Remove *.tmp', exact: true }).click();
  await expect.element(excludePatternInput()).toHaveFocus();
});
