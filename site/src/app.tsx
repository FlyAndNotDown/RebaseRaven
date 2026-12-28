import { useRef, useState, type MouseEvent, type RefObject } from "react";
import { ArrowDownToLineIcon, ArrowUpRightIcon, ArrowDownIcon, LanguagesIcon, MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { browserLocale, localeHref, SITE_LOCALES, type SiteLocale } from "./i18n";
import { useSiteTheme } from "./theme";
import { BrandMark } from "@/components/brand-mark";
import { GitHubMark } from "@/components/github-mark";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuCheckboxItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { HoverTip } from "@/components/ui/tooltip";
import { WorkspacePreview, type PreviewHandle } from "./workspace-preview";
import { FeatureStories } from "./feature-stories";
import { PlatformMark } from "./platform-mark";
import { Flight } from "./flight";
import { useSiteMotion } from "./motion";
import { LATEST_RELEASE_URL, REPOSITORY_URL } from "./release-downloads";
import { trackDemoStart, trackDownloadDialog, trackReleasePageOpen } from "./website-analytics";

const REPOSITORY = REPOSITORY_URL;

export function Site({ rootPage = false }: { rootPage?: boolean }) {
  const { t, i18n } = useTranslation();
  const otherLocales = SITE_LOCALES.filter(locale => locale !== i18n.language);
  const [downloadOpen, setDownloadOpen] = useState(false);
  const downloadTrigger = useRef<HTMLAnchorElement | null>(null);
  const preview = useRef<PreviewHandle>(null);
  const demoStarted = useRef(false);
  const mark = `${rootPage ? "./" : "../"}assets/raven.svg`;

  function startDemo() {
    if (demoStarted.current) return;
    demoStarted.current = true;
    trackDemoStart();
  }

  function openDownload(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    downloadTrigger.current = event.currentTarget;
    const source = event.currentTarget.dataset.downloadSource;
    if (source === "header" || source === "hero") trackDownloadDialog(source);
    setDownloadOpen(true);
  }

  return <div className="site-page">
    <a className="site-skip" href="#main">{t("nav.skip")}</a>
    <header className="site-header">
      <div className="site-wrap site-header-inner">
        <a className="site-brand" href={rootPage ? "./" : "../"} aria-label={t("nav.home")}><BrandMark src={mark} className="site-brand-mark" /></a>
        <nav className="site-navigation" aria-label={t("nav.main")}>
          <div className="site-sections">
            <a href="#features" onClick={() => preview.current?.open()}>{t("nav.workspace")}</a>
            <a href="#workflows">{t("nav.features")}</a>
            <a href="#source">{t("nav.open")}</a>
          </div>
          <HoverTip label={t("nav.source")}><Button variant="ghost" size="icon-sm" asChild className="site-source"><a href={REPOSITORY} aria-label={t("nav.source")}><GitHubMark /></a></Button></HoverTip>
          <LanguageMenu rootPage={rootPage} />
          <ThemeMenu />
          <Button asChild size="sm" className="site-download site-header-download"><a href={LATEST_RELEASE_URL} aria-label={t("nav.download")} data-download-source="header" onClick={openDownload}><span className="site-nav-download-label">{t("nav.download")}</span><ArrowDownToLineIcon /></a></Button>
        </nav>
      </div>
    </header>

    <main id="main">
      <section className="site-hero" aria-labelledby="hero-title">
        <div className="site-wrap site-hero-layout">
          <div className="site-hero-heading">
            <Flight mark={mark} />
            <div className="site-statement">
              <h1 id="hero-title" translate="no">RebaseRaven</h1>
              <p className="site-description">{t("concept.category")}</p>
              <div className="site-actions">
                <Button asChild size="lg"><a href={LATEST_RELEASE_URL} data-download-source="hero" onClick={openDownload}><ArrowDownToLineIcon />{t("hero.download")}</a></Button>
                <Button asChild size="lg" variant="outline"><a href="#features" onClick={() => preview.current?.open()}>{t("hero.explore")}<ArrowDownIcon /></a></Button>
              </div>
            </div>
          </div>
          <div id="features" className="site-canvas" role="region" data-nosnippet="" aria-label={t("preview.title")} onPointerDownCapture={startDemo} onKeyDownCapture={startDemo}>
            <noscript className="site-preview-caption">{t("preview.noscript")}</noscript>
            <WorkspacePreview ref={preview} />
          </div>
        </div>
      </section>

      <FeatureStories onPreview={repository => preview.current?.open(repository)} />

      <div className="site-wrap">
        <footer className="site-footer">
          <a className="site-signature" href="#main"><BrandMark src={mark} className="site-brand-mark" />RebaseRaven</a>
          <nav aria-label={t("nav.footer")}>
            <a href={`${REPOSITORY}/issues`}>{t("nav.feedback")}</a>
            <a href={`${REPOSITORY}/blob/dev/CONTRIBUTING.md`}>{t("nav.contribute")}</a>
            <a href={`${REPOSITORY}/blob/dev/LICENSE`}>{t("nav.license")}</a>
            {otherLocales.map(locale => <a key={locale} href={localeHref(locale, rootPage)} hrefLang={locale} lang={locale}>{t(`language.${locale}`, { lng: locale })}</a>)}
          </nav>
        </footer>
      </div>
    </main>
    <DownloadDialog open={downloadOpen} onOpenChange={setDownloadOpen} returnFocusTo={downloadTrigger} onReleaseOpen={() => {
      const source = downloadTrigger.current?.dataset.downloadSource;
      if (source === "header" || source === "hero") trackReleasePageOpen(source);
    }} />
  </div>;
}

function LanguageMenu({ rootPage }: { rootPage: boolean }) {
  const { t, i18n } = useTranslation();
  const links = SITE_LOCALES.map((locale: SiteLocale) => ({
    locale,
    href: localeHref(locale, rootPage),
    label: t(`language.${locale}`),
    current: i18n.language === locale ? "page" as const : undefined,
  }));
  return (
    <>
      <DropdownMenu>
        <HoverTip label={t("language.label")}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="site-language-trigger" aria-label={t("language.label")}>
              <LanguagesIcon />
            </Button>
          </DropdownMenuTrigger>
        </HoverTip>
        <DropdownMenuContent align="end">
          {links.map(({ locale, href, label, current }) => (
            <DropdownMenuItem key={locale} asChild>
              <a href={href} hrefLang={locale} aria-current={current}>{label}</a>
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem onSelect={() => {
            const target = new URL(localeHref(browserLocale(navigator.languages), rootPage), window.location.href);
            target.search = window.location.search;
            target.hash = window.location.hash;
            window.location.assign(target.href);
          }}>
            {t("language.automatic")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <noscript>
        <style>{".site-language-trigger { display: none; }"}</style>
        <details className="relative">
          <Button asChild variant="ghost" size="icon-sm">
            <summary aria-label={t("language.label")} className="list-none [&::-webkit-details-marker]:hidden"><LanguagesIcon /></summary>
          </Button>
          <div className="absolute right-0 z-50 grid min-w-max gap-1 rounded-md border bg-popover p-1 text-sm text-popover-foreground">
            {links.map(({ locale, href, label, current }) => (
              <a key={locale} href={href} hrefLang={locale} aria-current={current} className="rounded-sm px-2 py-1 hover:bg-accent">{label}</a>
            ))}
          </div>
        </details>
      </noscript>
    </>
  );
}

function ThemeMenu() {
  const { theme, setTheme } = useSiteTheme();
  const { status, setPaused } = useSiteMotion();
  const { t } = useTranslation();
  return <DropdownMenu><HoverTip label={t("theme.label")}><DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={t("theme.label")}><SunIcon className="hidden dark:block" /><MoonIcon className="dark:hidden" /></Button></DropdownMenuTrigger></HoverTip><DropdownMenuContent align="end" className="w-36"><DropdownMenuRadioGroup value={theme} onValueChange={(value) => { if (value === "light" || value === "dark" || value === "system") setTheme(value); }}>{([{ value: "light", icon: SunIcon }, { value: "dark", icon: MoonIcon }, { value: "system", icon: MonitorIcon }] as const).map(({ value, icon: Icon }) => <DropdownMenuRadioItem key={value} value={value}><Icon /><span>{t(`theme.${value}`)}</span></DropdownMenuRadioItem>)}</DropdownMenuRadioGroup><DropdownMenuSeparator /><DropdownMenuCheckboxItem checked={status === "auto"} disabled={status === "reduced"} onCheckedChange={checked => setPaused(checked !== true)}>{t("motion.enabled")}</DropdownMenuCheckboxItem></DropdownMenuContent></DropdownMenu>;
}

function DownloadDialog({ open, onOpenChange, returnFocusTo, onReleaseOpen }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusTo: RefObject<HTMLAnchorElement | null>;
  onReleaseOpen: () => void;
}) {
  const { t } = useTranslation();
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="site-download-dialog sm:max-w-sm" onCloseAutoFocus={event => { event.preventDefault(); returnFocusTo.current?.focus(); }}>
      <DialogHeader>
        <DialogTitle>{t("download.dialog.title")}</DialogTitle>
        <DialogDescription className="sr-only">{t("download.dialog.body")}</DialogDescription>
      </DialogHeader>
      <ul className="site-download-platforms" aria-label={t("download.supported")}>
        <li aria-label="macOS Apple Silicon"><span role="img" aria-hidden="true"><PlatformMark platform="macos" width="36" height="36" /></span><span>macOS<small>Apple Silicon</small></span></li>
        <li aria-label="Windows x64"><span role="img" aria-hidden="true"><PlatformMark platform="windows" width="32" height="32" /></span><span>Windows<small>x64</small></span></li>
      </ul>
      <Button variant="outline" asChild className="site-release-link">
        <a href={LATEST_RELEASE_URL} onClick={onReleaseOpen}><GitHubMark className="size-5" /><span>GitHub Releases</span><ArrowUpRightIcon /></a>
      </Button>
    </DialogContent>
  </Dialog>;
}
