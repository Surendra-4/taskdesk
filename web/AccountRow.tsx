// The sidebar's bottom row, like Claude Code's desktop app: the person's avatar, name and role in one line, a
// chevron at the right. A click opens a menu above it: Settings (⌘,), AI providers (⇧A, the models and providers dialog),
// Shortcuts (?), Language (English / Deutsch), Help (a side menu: docs, welcome tour, report a bug) and, in the desktop app connected to a server, Sign out.
import { ariaKeys } from './keys.ts';
import { useState, type ReactNode } from 'react';
import { Kbd } from './ui.tsx';
import { I } from './icons.tsx';
import { LANGUAGES, useT, type Lang } from './i18n.ts';
import { Avatar } from './Team.tsx';
import { personColor } from './team.ts';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from './components/ui/dropdown-menu.tsx';

export const DOCS_URL = 'https://taskdesk.dev/docs/';

export function AccountRow({ person, name, admin, connected, lang, cloudUrl, onLanguage, onSettings, onModels, onShortcuts, onTour, onReport, onSignOut }: {
  /** The person's id on a shared server; null for a single person (then the avatar shows the name's initial). */
  person: string | null;
  name: string;
  admin: boolean;
  connected: boolean;
  lang: Lang;
  /** Managed Taskdesk Cloud account URL (e.g. https://app.taskdesk.dev) when running on a managed server. */
  cloudUrl?: string;
  onLanguage: (lang: Lang) => void;
  onSettings: () => void;
  /** Opens the AI providers dialog (⇧A). */
  onModels: () => void;
  onShortcuts: () => void;
  onTour: () => void;
  onReport: () => void;
  /** Only where signing out exists: the desktop app connected to a server (it leaves that server). */
  onSignOut?: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const item = (icon: ReactNode, label: string, run: () => void, key?: string) => (
    <DropdownMenuItem onSelect={run} aria-keyshortcuts={ariaKeys(key)}>
      <span className="acct-menu-icon">{icon}</span>
      <span className="acct-menu-label">{label}</span>
      {key && <Kbd hint>{key}</Kbd>}
    </DropdownMenuItem>
  );
  // shadcn's DropdownMenu above the row; Language and Help are its side menus (DropdownMenuSub: Radix keeps a side
  // menu open while the pointer is on its way to it, and → / ← open and close it from the keyboard).
  return (
    <div className="acct-row-wrap">
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={`side-acct-row ${open ? 'on' : ''}`}
            data-tip={open ? undefined : `${connected ? '' : t('Service offline · ')}${t('Settings, AI providers, shortcuts, language and help')}`}
          >
            <span className="acct-row-avatar">
              {person ? (
                <Avatar person={person} size={22} />
              ) : (
                <span className="avatar" style={{ width: 22, height: 22, fontSize: 12, background: personColor(name) }} aria-hidden>
                  {(name.trim()[0] ?? '?').toUpperCase()}
                </span>
              )}
              {!connected && <span className="acct-row-off" />}
            </span>
            <span className="acct-row-name">{name}</span>
            {connected ? admin && <span className="acct-row-role">· {t('admin')}</span> : <span className="acct-row-role bad">· {t('offline')}</span>}
            <span className="acct-row-chev"><I.chevron /></span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="acct-menu" aria-label={t('Account menu')}>
          {item(<I.gear />, t('Settings'), onSettings, '⌘,')}
          {item(<I.sparkle />, t('AI providers'), onModels, '⇧A')}
          {cloudUrl && (
            <DropdownMenuItem onSelect={() => window.open(cloudUrl, '_blank', 'noopener')}>
              <span className="acct-menu-icon"><I.user /></span>
              <span className="acct-menu-label">{t('Account & billing')}</span>
              <span className="acct-menu-more"><I.external /></span>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={onShortcuts} data-hint="help" aria-keyshortcuts={ariaKeys("?")}>
            <span className="acct-menu-icon">
              <I.keyboard />
            </span>
            <span className="acct-menu-label">{t('Shortcuts')}</span>
            <Kbd hint>?</Kbd>
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <span className="acct-menu-icon"><I.globe /></span>
              <span className="acct-menu-label">{t('Language')}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="acct-menu-flyout" sideOffset={4} alignOffset={-4}>
              <DropdownMenuRadioGroup value={lang} onValueChange={(v) => onLanguage(v as Lang)}>
                {LANGUAGES.map((l) => (
                  <DropdownMenuRadioItem key={l.code} value={l.code}>
                    <span className="acct-menu-label">{l.native}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <span className="acct-menu-icon"><I.question /></span>
              <span className="acct-menu-label">{t('Help')}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="acct-menu-flyout" sideOffset={4} alignOffset={-4}>
              <DropdownMenuItem onSelect={() => window.open(DOCS_URL, '_blank', 'noopener')}>
                <span className="acct-menu-label">{t('Docs')}</span>
                <span className="acct-menu-more"><I.external /></span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onTour}>
                <span className="acct-menu-label">{t('Welcome tour')}</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onReport} aria-keyshortcuts={ariaKeys("⇧Q")}>
                <span className="acct-menu-label">{t('Report a bug')}</span>
                <Kbd hint>⇧Q</Kbd>
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {onSignOut && (
            <>
              <DropdownMenuSeparator />
              {item(<I.signOut />, t('Sign out'), onSignOut)}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
