<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { listen, type UnlistenFn } from '@tauri-apps/api/event';
  import { revealItemInDir } from '@tauri-apps/plugin-opener';
  import { ask } from '@tauri-apps/plugin-dialog';
  import { writeText } from '@tauri-apps/plugin-clipboard-manager';
  import { join } from '@tauri-apps/api/path';
  import {
    ensureHistoriesDir,
    formatFilePreview,
    getFileList,
    getHistoriesDir,
    loadFile,
    type DeleteOptions,
    type DeleteOutcome
  } from '../utils/fileUtils';
  import { getDateTimeString, humanReadableTime } from '../utils/dateTime';
  import { CONFIG_CHANGED_EVENT, loadConfig } from '../utils/configUtils';
  import { DEFAULT_OLD_FILE_DAYS, type SettingsView } from '../utils/settingsForm';
  import {
    PERSONAL_INFO_KINDS,
    enabledPersonalInfoKinds,
    findPersonalInfo,
    type PersonalInfoKind
  } from '../utils/personalInfo';

  interface Props {
    show: boolean;
    activeFileName: string | null;
    scratchpadActive: boolean;
    switching: boolean;
    onSelectFile: (fileName: string | null) => void;
    /// Delete saved files. The page closes a deleted file that is open. Resolves to null when
    /// the deletion did not run (the page has already shown why)
    onDeleteFiles: (fileNames: string[], options?: DeleteOptions) => Promise<DeleteOutcome | null>;
  }

  let { show, activeFileName, scratchpadActive, switching, onSelectFile, onDeleteFiles }: Props = $props();
  let files = $state<{ name: string; date: Date | null }[]>([]);
  let loading = $state(false);
  let error = $state('');
  let revealError = $state('');
  let filePreviews = $state<Record<string, string>>({});
  let summaries = $state<Record<string, string>>({});
  let loadVersion = 0;
  /// Result of the last delete / clean-up, shown under the header
  let notice = $state('');
  let busy = $state(false);

  /// Right-click menu for a saved file (CYBERNEURA-DEV-1722)
  let contextMenu = $state<{ name: string; x: number; y: number } | null>(null);
  /// The row the menu was opened from, to give it focus back when the menu closes
  let contextMenuOrigin: HTMLElement | null = null;
  let contextMenuElement = $state<HTMLDivElement | null>(null);

  /// Personal information filter (CYBERNEURA-DEV-1720): only files with matches are listed
  let personalInfoFilter = $state(false);
  let personalInfoKinds = $state<PersonalInfoKind[]>([]);
  let personalInfoMatches = $state<Record<string, PersonalInfoKind[]>>({});
  let personalInfoScanning = $state(false);

  const visibleFiles = $derived(
    personalInfoFilter ? files.filter(({ name }) => personalInfoMatches[name]?.length) : files
  );
  const headerButtonClass =
    'rounded px-1.5 py-0.5 text-sm text-neutral-600 hover:bg-neutral-200 disabled:opacity-50 dark:text-neutral-300 dark:hover:bg-neutral-700 aria-pressed:bg-blue-100 aria-pressed:text-blue-900 dark:aria-pressed:bg-blue-900/60 dark:aria-pressed:text-blue-100';

  const fileRowClass = 'block w-full rounded px-2 py-1.5 text-left hover:bg-neutral-200/70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600 dark:hover:bg-neutral-700 aria-[current=true]:bg-blue-100 aria-[current=true]:text-blue-950 dark:aria-[current=true]:bg-blue-900/60 dark:aria-[current=true]:text-blue-100';

  onMount(() => {
    let unlisten: UnlistenFn | undefined;
    let destroyed = false;
    listen<{ file_name: string; summary: string }>('history-summary-generated', ({ payload }) => {
      summaries[payload.file_name] = payload.summary;
    }).then((stop) => {
      if (destroyed) stop();
      else unlisten = stop;
    }).catch((err) => console.error('Failed to listen for history summaries:', err));

    window.addEventListener(CONFIG_CHANGED_EVENT, applySavedSettings);

    return () => {
      destroyed = true;
      unlisten?.();
      window.removeEventListener(CONFIG_CHANGED_EVENT, applySavedSettings);
      loadVersion++;
    };
  });

  $effect(() => {
    if (show) {
      revealError = '';
      notice = '';
      reload();
    } else {
      contextMenu = null;
    }
  });

  export async function reload() {
    const version = ++loadVersion;
    loading = true;
    error = '';
    filePreviews = {};
    try {
      const names = await getFileList();
      if (version !== loadVersion) return;
      files = names.map((name) => ({ name, date: getFileDate(name) }));
      personalInfoMatches = {};
      if (names.length === 0) return;

      // 要約の生成やプレビューの読み込み中もファイルを選べるようにする
      invoke<Record<string, string>>('get_history_summaries', { fileNames: names }).then((loaded) => {
        if (version === loadVersion) Object.assign(summaries, loaded);
      }).catch((err) => console.error('Failed to load history summaries:', err));

      // One read per file serves both the preview and the personal information filter
      const scanning = personalInfoFilter;
      if (scanning) personalInfoScanning = true;
      const reads = names.map((name) =>
        loadFile(name).then((content) => {
          if (version !== loadVersion) return;
          filePreviews[name] ??= formatFilePreview(content);
          if (scanning) personalInfoMatches[name] ??= findPersonalInfo(content, personalInfoKinds);
        }).catch((err) => console.error(`Failed to load preview for ${name}:`, err))
      );
      if (scanning) {
        Promise.allSettled(reads).then(() => {
          if (version === loadVersion) personalInfoScanning = false;
        });
      }
    } catch (err) {
      if (version === loadVersion) error = 'Failed to load files';
      console.error(err);
    } finally {
      if (version === loadVersion) loading = false;
    }
  }

  export function updatePreview(fileName: string, content: string) {
    filePreviews[fileName] = formatFilePreview(content);
    if (personalInfoFilter) personalInfoMatches[fileName] = findPersonalInfo(content, personalInfoKinds);
  }

  /// Read every listed file and record which kinds of personal information it contains.
  /// Only the files in the sidebar (the latest 200) are scanned. A result written by
  /// updatePreview after a save is newer than this scan's read, so it is kept (`??=`)
  async function scanPersonalInfo() {
    const version = loadVersion;
    personalInfoMatches = {};
    personalInfoScanning = true;
    try {
      await Promise.allSettled(
        files.map(async ({ name }) => {
          try {
            const content = await loadFile(name);
            if (version === loadVersion) personalInfoMatches[name] ??= findPersonalInfo(content, personalInfoKinds);
          } catch (err) {
            console.error(`Failed to scan ${name}:`, err);
          }
        })
      );
    } finally {
      if (version === loadVersion) personalInfoScanning = false;
    }
  }

  /// Read the enabled patterns from config.yaml. False when none is enabled
  async function loadPersonalInfoKinds() {
    try {
      personalInfoKinds = enabledPersonalInfoKinds(await loadConfig());
    } catch (err) {
      console.error('Failed to load settings:', err);
      personalInfoKinds = enabledPersonalInfoKinds({});
    }
    if (personalInfoKinds.length > 0) return true;
    notice = 'All personal information patterns are turned off in Settings.';
    return false;
  }

  async function togglePersonalInfoFilter() {
    notice = '';
    if (personalInfoFilter) {
      personalInfoFilter = false;
      personalInfoMatches = {};
      return;
    }
    if (!(await loadPersonalInfoKinds())) return;
    personalInfoFilter = true;
    await scanPersonalInfo();
  }

  // Settings saved while the filter is on: apply the new patterns
  async function applySavedSettings() {
    if (!personalInfoFilter) return;
    notice = '';
    if (await loadPersonalInfoKinds()) {
      await scanPersonalInfo();
    } else {
      personalInfoFilter = false;
      personalInfoMatches = {};
    }
  }

  function kindLabels(kinds: PersonalInfoKind[] | undefined) {
    return PERSONAL_INFO_KINDS.filter(({ kind }) => kinds?.includes(kind))
      .map(({ label }) => label)
      .join(' · ');
  }

  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

  function describeOutcome(outcome: DeleteOutcome) {
    const parts = [`Deleted ${plural(outcome.deleted.length, 'file')}.`];
    if (outcome.skipped.length > 0) {
      const [name, reason] = outcome.skipped[0];
      parts.push(`${plural(outcome.skipped.length, 'file')} not deleted (${name}: ${reason}).`);
    }
    return parts.join(' ');
  }

  // Delete saved files not modified for the configured number of days (CYBERNEURA-DEV-1721)
  async function deleteOldFiles() {
    if (busy) return;
    busy = true;
    notice = '';
    try {
      // Read the local settings the Settings window shows (no override command). Stop when
      // the age cannot be determined instead of falling back to the default
      const settings = await invoke<SettingsView>('get_settings', { loadOverride: false });
      const invalid = settings.local.invalid.find(({ field }) => field === 'old_file_days');
      if (!settings.editable || invalid) {
        notice = `Cannot read old_file_days: ${invalid?.message ?? settings.readonly_reason ?? 'config.yaml is unreadable'}. Fix it in Settings.`;
        return;
      }
      const days = settings.local.old_file_days ?? DEFAULT_OLD_FILE_DAYS;
      // Keep the file that is open in the editor (checked again when deleting)
      const names = (await invoke<string[]>('list_old_history_files', { days })).filter(
        (name) => name !== activeFileName
      );
      if (names.length === 0) {
        notice = `No files older than ${plural(days, 'day')}.`;
        return;
      }
      const confirmed = await ask(
        `Delete ${plural(names.length, 'file')} not modified in the last ${plural(days, 'day')}? This cannot be undone.`,
        { title: 'Delete Old Files', kind: 'warning', okLabel: 'Delete', cancelLabel: 'Cancel' }
      );
      if (!confirmed) return;
      const outcome = await onDeleteFiles(names, { olderThanDays: days, keepOpenFile: true });
      if (outcome) notice = describeOutcome(outcome);
      await reload();
    } catch (err) {
      notice = `Failed to delete old files: ${String(err)}`;
      console.error('Failed to delete old files:', err);
    } finally {
      busy = false;
    }
  }

  async function openContextMenu(event: MouseEvent, name: string) {
    event.preventDefault();
    let { clientX: x, clientY: y } = event;
    // Opened from the keyboard (context menu key / Shift+F10): place it under the row
    if (x === 0 && y === 0 && event.currentTarget instanceof HTMLElement) {
      const rect = event.currentTarget.getBoundingClientRect();
      x = rect.left + 16;
      y = rect.top + rect.height / 2;
    }
    contextMenuOrigin = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    contextMenu = { name, x, y };
    await tick();
    if (!contextMenuElement) return;
    // Keep the menu inside the window
    const rect = contextMenuElement.getBoundingClientRect();
    contextMenu = {
      name,
      x: Math.max(4, Math.min(x, window.innerWidth - rect.width - 4)),
      y: Math.max(4, Math.min(y, window.innerHeight - rect.height - 4))
    };
    contextMenuElement.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }

  function closeContextMenu(restoreFocus = false) {
    contextMenu = null;
    if (restoreFocus && contextMenuOrigin?.isConnected) contextMenuOrigin.focus();
    contextMenuOrigin = null;
  }

  function handleContextMenuKeydown(event: KeyboardEvent) {
    if (!contextMenuElement) return;
    const items = Array.from(contextMenuElement.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'));
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      closeContextMenu(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      items[(index + step + items.length) % items.length]?.focus();
    }
  }

  async function copyFullPath(name: string) {
    closeContextMenu(true);
    notice = '';
    try {
      await writeText(await join(await getHistoriesDir(), name));
      notice = 'Copied the full path.';
    } catch (err) {
      notice = `Failed to copy the path: ${String(err)}`;
      console.error('Failed to copy the path:', err);
    }
  }

  async function deleteFile(name: string) {
    closeContextMenu();
    if (busy) return;
    busy = true;
    notice = '';
    try {
      const label = summaries[name] ? `"${summaries[name]}" (${name})` : name;
      const confirmed = await ask(`Delete ${label}? This cannot be undone.`, {
        title: 'Delete File',
        kind: 'warning',
        okLabel: 'Delete',
        cancelLabel: 'Cancel'
      });
      if (!confirmed) return;
      const outcome = await onDeleteFiles([name]);
      if (outcome && outcome.deleted.length === 0) notice = describeOutcome(outcome);
      await reload();
    } catch (err) {
      notice = `Failed to delete the file: ${String(err)}`;
      console.error('Failed to delete the file:', err);
    } finally {
      busy = false;
    }
  }

  function getFileDate(fileName: string): Date | null {
    const match = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.md$/i.exec(fileName);
    if (!match) return null;
    const date = new Date(parseInt(match[1] + match[2], 16));
    return date.getFullYear() >= 2020 && date.getTime() <= Date.now() + 86400000 ? date : null;
  }

  async function revealInFinder() {
    revealError = '';
    try {
      await ensureHistoriesDir();
      await revealItemInDir(await getHistoriesDir());
    } catch (err) {
      revealError = 'Failed to reveal in Finder';
      console.error('Failed to reveal in Finder:', err);
    }
  }
</script>

{#if show}
  <aside
    id="file-sidebar"
    aria-labelledby="file-sidebar-title"
    class="flex w-64 max-w-[46%] shrink-0 flex-col border-r border-neutral-300 bg-neutral-50 text-neutral-900 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100"
  >
    <div class="flex items-center gap-1 border-b border-neutral-200 px-3 py-1.5 dark:border-neutral-700">
      <h2 id="file-sidebar-title" class="text-sm font-semibold">Files</h2>
      <span class="flex-1"></span>
      <button
        type="button"
        class={headerButtonClass}
        onclick={deleteOldFiles}
        disabled={busy || switching}
        aria-label="Delete old files"
        title="Delete old files"
        data-annotate="button-delete-old-files"
      >
        <i class="bi bi-calendar-x" aria-hidden="true"></i>
      </button>
      <button
        type="button"
        class={headerButtonClass}
        onclick={togglePersonalInfoFilter}
        aria-pressed={personalInfoFilter}
        aria-label="Filter by personal information"
        title="Show only files with personal information (email, phone, address)"
        data-annotate="button-filter-personal-info"
      >
        <i class="bi bi-person-vcard" aria-hidden="true"></i>
      </button>
      <button
        type="button"
        class={headerButtonClass}
        onclick={revealInFinder}
        aria-label="Reveal in Finder"
        title="Reveal in Finder"
        data-annotate="button-reveal-files"
      >
        <i class="bi bi-folder2-open" aria-hidden="true"></i>
      </button>
    </div>

    {#if revealError}
      <p role="alert" class="px-3 py-2 text-xs text-red-700 dark:text-red-400">{revealError}</p>
    {/if}
    {#if notice}
      <p role="status" class="px-3 py-2 text-xs text-neutral-600 dark:text-neutral-300" data-annotate="text-files-notice">{notice}</p>
    {/if}
    {#if personalInfoFilter}
      <p class="flex items-center gap-1 px-3 py-1 text-xs text-blue-900 bg-blue-50 dark:text-blue-100 dark:bg-blue-950/50">
        <i class="bi bi-funnel" aria-hidden="true"></i>
        <span class="flex-1 truncate">Personal info: {kindLabels(personalInfoKinds)}</span>
      </p>
    {/if}

    <div class="border-b border-neutral-200 p-1.5 dark:border-neutral-700">
      <button
        type="button"
        class={fileRowClass}
        aria-current={scratchpadActive ? 'true' : undefined}
        disabled={switching}
        onclick={() => onSelectFile(null)}
        data-annotate="button-open-scratchpad"
      >
        <span class="flex items-center gap-2">
          <i class="bi bi-pencil-square" aria-hidden="true"></i>
          <span class="truncate text-sm font-medium">Scratchpad</span>
        </span>
      </button>
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto p-1.5">
      {#if error}
        <p role="alert" class="px-2 py-3 text-xs text-red-700 dark:text-red-400">{error}</p>
      {:else if visibleFiles.length === 0}
        <p role="status" class="px-2 py-3 text-xs text-neutral-500 dark:text-neutral-400">
          {#if loading}
            Loading files…
          {:else if personalInfoFilter}
            {personalInfoScanning ? 'Scanning files…' : 'No files with personal information'}
          {:else}
            No saved files yet
          {/if}
        </p>
      {:else}
        <ul>
          {#each visibleFiles as { name, date } (name)}
            <li>
              <button
                type="button"
                class={fileRowClass}
                aria-current={activeFileName === name ? 'true' : undefined}
                aria-haspopup="menu"
                disabled={switching}
                onclick={() => onSelectFile(name)}
                oncontextmenu={(event) => openContextMenu(event, name)}
                data-annotate="button-open-saved-file"
              >
                <span class="flex items-center gap-2">
                  <i class="bi bi-file-earmark-text shrink-0" aria-hidden="true"></i>
                  <span class="truncate text-sm font-medium" title={summaries[name] ? 'Saved summary' : name}>
                    {summaries[name] ?? name}
                  </span>
                </span>
                {#if summaries[name] || date}
                  <span class="mt-0.5 flex items-baseline gap-1.5 text-xs text-neutral-500 dark:text-neutral-400">
                    {#if summaries[name]}
                      <span class="truncate" title={name}>{name}</span>
                    {/if}
                    {#if date}
                      <time class="shrink-0" datetime={date.toISOString()} title={getDateTimeString(date)}>
                        {humanReadableTime(date.getTime(), 'en')}
                      </time>
                    {/if}
                  </span>
                {/if}
                {#if personalInfoFilter && personalInfoMatches[name]?.length}
                  <span class="mt-0.5 flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
                    <i class="bi bi-person-vcard" aria-hidden="true"></i>
                    {kindLabels(personalInfoMatches[name])}
                  </span>
                {/if}
                {#if filePreviews[name]}
                  <span class="mt-1 line-clamp-3 text-xs leading-relaxed whitespace-pre-line wrap-anywhere text-neutral-600 dark:text-neutral-400">
                    {filePreviews[name]}
                  </span>
                {/if}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </aside>

  {#if contextMenu}
    {@const menuFile = contextMenu.name}
    <!-- Clicking anywhere outside closes the menu -->
    <div
      class="fixed inset-0 z-40"
      role="presentation"
      onmousedown={() => closeContextMenu()}
      oncontextmenu={(event) => {
        event.preventDefault();
        closeContextMenu();
      }}
    ></div>
    <div
      bind:this={contextMenuElement}
      role="menu"
      tabindex="-1"
      aria-label={`Actions for ${menuFile}`}
      class="fixed z-50 min-w-44 rounded-md border border-neutral-300 bg-white py-1 text-sm text-neutral-900 shadow-lg dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100"
      style={`left: ${contextMenu.x}px; top: ${contextMenu.y}px`}
      onkeydown={handleContextMenuKeydown}
      data-annotate="menu-saved-file"
    >
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-neutral-100 focus:bg-neutral-100 focus:outline-none dark:hover:bg-neutral-700 dark:focus:bg-neutral-700"
        onclick={() => copyFullPath(menuFile)}
        data-annotate="menuitem-copy-full-path"
      >
        <i class="bi bi-clipboard" aria-hidden="true"></i>
        Copy Full Path
      </button>
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-red-700 hover:bg-red-50 focus:bg-red-50 focus:outline-none dark:text-red-400 dark:hover:bg-red-950/50 dark:focus:bg-red-950/50"
        disabled={busy || switching}
        onclick={() => deleteFile(menuFile)}
        data-annotate="menuitem-delete-file"
      >
        <i class="bi bi-trash3" aria-hidden="true"></i>
        Delete File…
      </button>
    </div>
  {/if}
{/if}
