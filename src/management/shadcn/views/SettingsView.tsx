import { Check, Globe, Monitor, Moon, Sun } from 'lucide-react';
import type { Locale } from '../../i18n/index.ts';
import type { ThemePreference } from '../../theme/index.ts';
import { Alert, AlertDescription } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/ui/card.tsx';
import { Separator } from '../components/ui/separator.tsx';
import { useI18n, useTheme } from '../lib/preferences.tsx';
import { cn } from '../lib/utils.ts';

export function SettingsView() {
  const { locale, setLocale, t } = useI18n();
  const { preference, resolved, setTheme } = useTheme();

  const languageOptions: readonly {
    readonly code: Locale;
    readonly label: string;
    readonly sub: string;
  }[] = [
    { code: 'ko', label: t('lang.ko'), sub: 'ko' },
    { code: 'en', label: t('lang.en'), sub: 'en' },
  ];

  const themeOptions: readonly {
    readonly value: ThemePreference;
    readonly label: string;
    readonly desc: string;
    readonly icon: typeof Monitor;
  }[] = [
    {
      value: 'system',
      label: t('theme.system'),
      desc: t('theme.systemDesc'),
      icon: Monitor,
    },
    {
      value: 'light',
      label: t('theme.light'),
      desc: t('theme.lightDesc'),
      icon: Sun,
    },
    {
      value: 'dark',
      label: t('theme.dark'),
      desc: t('theme.darkDesc'),
      icon: Moon,
    },
  ];

  return (
    <section aria-label={t('settings.title')} className="flex flex-col gap-6">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
          {t('settings.title')}
        </h1>
        <p className="text-xs text-muted-foreground sm:text-sm">{t('settings.subtitle')}</p>
      </div>

      <Separator />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2">
              <Globe className="size-4 text-muted-foreground" aria-hidden="true" />
              {t('lang.cardTitle')}
            </CardTitle>
            <CardDescription>{t('lang.cardDescription')}</CardDescription>
            <CardAction>
              <Badge variant="secondary">{t('lang.cardTag')}</Badge>
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <fieldset
              aria-label={t('lang.switchAria')}
              className="m-0 grid grid-cols-1 gap-3 border-0 p-0 sm:grid-cols-2"
            >
              {languageOptions.map((opt) => {
                const active = locale === opt.code;
                return (
                  <button
                    key={opt.code}
                    type="button"
                    data-settings-locale={opt.code}
                    aria-pressed={active}
                    onClick={() => setLocale(opt.code)}
                    className={cn(
                      'flex flex-col items-start gap-1 rounded-lg border p-3.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      active
                        ? 'border-primary bg-accent text-accent-foreground'
                        : 'border-border bg-card text-foreground hover:bg-muted/60',
                    )}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{opt.label}</span>
                      {active ? (
                        <Check className="size-4 text-primary shrink-0" aria-hidden="true" />
                      ) : null}
                    </div>
                    <span className="font-mono text-xs text-muted-foreground">{opt.sub}</span>
                  </button>
                );
              })}
            </fieldset>
            <p className="text-xs text-muted-foreground">{t('lang.autoDetectedNote')}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2">
              {resolved === 'dark' ? (
                <Moon className="size-4 text-muted-foreground" aria-hidden="true" />
              ) : (
                <Sun className="size-4 text-muted-foreground" aria-hidden="true" />
              )}
              {t('theme.cardTitle')}
            </CardTitle>
            <CardDescription>{t('theme.cardDescription')}</CardDescription>
            <CardAction>
              <Badge variant="secondary">{t('theme.cardTag')}</Badge>
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <fieldset
              aria-label={t('theme.switchAria')}
              className="m-0 grid grid-cols-1 gap-3 border-0 p-0 sm:grid-cols-3"
            >
              {themeOptions.map((opt) => {
                const active = preference === opt.value;
                const Icon = opt.icon;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    data-settings-theme={opt.value}
                    aria-pressed={active}
                    onClick={() => setTheme(opt.value)}
                    className={cn(
                      'flex flex-col items-start gap-1.5 rounded-lg border p-3.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      active
                        ? 'border-primary bg-accent text-accent-foreground'
                        : 'border-border bg-card text-foreground hover:bg-muted/60',
                    )}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                        <Icon className="size-4 shrink-0" aria-hidden="true" />
                        {opt.label}
                      </span>
                      {active ? (
                        <Check className="size-4 text-primary shrink-0" aria-hidden="true" />
                      ) : null}
                    </div>
                    <span className="text-xs text-muted-foreground leading-snug">{opt.desc}</span>
                  </button>
                );
              })}
            </fieldset>
            <p className="text-xs text-muted-foreground">
              {t('theme.effectiveStatus', {
                resolved: resolved === 'dark' ? t('theme.dark') : t('theme.light'),
              })}
            </p>
          </CardContent>
        </Card>
      </div>

      <Alert>
        <AlertDescription>{t('settings.localOnlyNote')}</AlertDescription>
      </Alert>
    </section>
  );
}
