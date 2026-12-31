const REPO_OWNER = 'PatrikMaltacm';
const REPO_NAME = 'maestrinho';
const API_LATEST_URL = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const RELEASES_LATEST_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const RELEASES_ALL_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`;
const ALLOWED_URL_RE = new RegExp(
  `^https://github\\.com/${REPO_OWNER}/${REPO_NAME}/`,
);

const CACHE_KEY = 'maestrinho_latest_release_v1';
const CACHE_TTL_MS = 5 * 60 * 1000;
const LANG_KEY = 'maestrinho_web_lang';

const I18N = {
  pt: {
    pageTitle: 'maestrinho — Download para Windows',
    toggleLabel: 'EN',
    'nav.download': 'Download',
    'nav.features': 'Recursos',
    'nav.install': 'Instalação',
    'hero.pillLoading': 'Buscando última release…',
    'hero.pillReady': '{tag} · Open Source · MIT',
    'hero.pillFallback': 'GitHub Releases · Open Source · MIT',
    'hero.title': 'Orquestre seus agentes de código em um canvas espacial.',
    'hero.lead':
      'Organize múltiplos agentes CLI lado a lado, controle quem conversa com quem por cabos visuais, isole tarefas em Git worktree Floors e atualize direto pelo app com assinatura Ed25519.',
    'download.primary': 'Baixar para Windows (x64)',
    'download.primaryMetaLoading': 'Obtendo instalador NSIS mais recente…',
    'download.primaryMetaFallback': 'Abrir última release no GitHub',
    'download.msi': 'Instalador MSI',
    'download.allReleases': 'Todas as releases',
    'download.chipUpdater': 'Auto-update Ed25519',
    'download.statusLoading': 'Conectando à API pública das GitHub Releases…',
    'download.statusReady': 'Obtido direto de GitHub Releases · publicado em {date}',
    'download.statusFallback':
      'Não foi possível consultar a API agora. Os botões abrem diretamente a última release no GitHub.',
    'details.title': 'Última release publicada',
    'details.subtitleLoading': 'Carregando detalhes de PatrikMaltacm/maestrinho…',
    'details.subtitleReady': '{name} · publicado em {date}',
    'details.subtitleFallback': 'Consulte os arquivos direto na página de Releases do GitHub.',
    'details.assetsLoading': 'Os links diretos aparecem assim que a API do GitHub responder.',
    'details.assetsFallback': 'Abrir página de Releases para baixar os instaladores',
    'details.assetNsisKind': 'Instalador NSIS (recomendado · tudo-em-um)',
    'details.assetMsiKind': 'Pacote MSI (Windows Installer)',
    'details.assetChecksumsKind': 'Checksums SHA-256 dos instaladores',
    'details.notesHeading': 'Notas da release',
    'details.viewOnGithub': 'Ver no GitHub →',
    'details.notesLoading': 'Consultando notas da versão…',
    'details.notesEmpty': 'Sem notas adicionais para esta release.',
    'details.notesFallback': 'Clique em "Ver no GitHub →" para ler as notas completas desta versão.',
    'verify.title': 'Verificar integridade (SHA-256)',
    'verify.desc':
      'Execute no PowerShell na pasta de downloads e compare com o arquivo SHA256SUMS.txt da release.',
    'smartscreen.title': 'Aviso do Windows SmartScreen',
    'smartscreen.desc':
      'Como os instaladores open source ainda não possuem certificado pago de code signing, o Windows pode exibir “Editor desconhecido” na primeira execução. Clique em Mais informações → Executar assim mesmo. Todas as builds são geradas no GitHub Actions com SHA256SUMS.txt, Build Provenance Attestation e assinatura Ed25519 para updates dentro do app.',
    'features.title': 'Feito para fluxos multi-agente locais',
    'features.lead':
      'Tauri v2, React 19 e Rust com foco em isolamento, performance nativa no Windows (ConPTY) e zero lock-in.',
    'features.f1Title': 'Canvas Espacial 2D & Bands',
    'features.f1Desc':
      'Pan/zoom suave, minimapa, modo Lift, Dock lateral e Bands coloridos que movem e enquadram grupos de nós sem encerrar terminais.',
    'features.f2Title': 'Terminais Multi-Provider',
    'features.f2Desc':
      'ConPTY + xterm.js v6 com truecolor para agy, Claude Code, Codex, Gemini CLI, OpenCode ou Shell local.',
    'features.f3Title': 'ACL por Cabos & Broker A2A',
    'features.f3Desc':
      'Conecte cards para liberar comunicação via IPC local, maestrinho-cli, servidor stdio maestrinho-mcp e skill auto-instalada.',
    'features.f4Title': 'Floors & Floor Landing',
    'features.f4Desc':
      'Isole tarefas em Git worktrees, inspecione o diff visual arquivo a arquivo, faça merge (--no-ff, squash ou rebase) ou abra PR via gh.',
    'features.f5Title': 'File Tree & Sessões Persistentes',
    'features.f5Desc':
      'Explorador sincronizado com notify, scrollback salvo com redação de tokens e retomada via providerSessionId + hooks automáticos.',
    'features.f6Title': 'Updates Assinados no App',
    'features.f6Desc':
      'Verificação e instalação dentro da janela de Configurações com validação criptográfica Ed25519 direto das GitHub Releases.',
    'install.title': 'Como começar em 3 passos',
    'install.s1Title': 'Baixe o instalador NSIS',
    'install.s1Desc':
      'Use o botão acima para baixar o arquivo *-setup.exe mais recente com os 3 binários incluídos.',
    'install.s2Title': 'Instale no Windows 10/11 (x64)',
    'install.s2Desc':
      'Execute o instalador (o WebView2 Runtime já vem instalado no Windows 11). Feche versões antigas antes de reinstalar.',
    'install.s3Title': 'Abra um projeto e atualize pelo app',
    'install.s3Desc':
      'Selecione uma pasta local para criar o workspace em .maestrinho/. Novas versões aparecem em Configurações → Atualizações.',
    'build.title': 'Ou compile a partir do código-fonte',
    'build.desc':
      'Não requer chave privada de assinatura para compilar localmente (Node.js 20+ e Rust stable).',
    'footer.copy': 'maestrinho · Licença MIT · Open Source',
    'common.copy': 'Copiar',
    'common.copied': 'Copiado!',
  },
  en: {
    pageTitle: 'maestrinho — Download for Windows',
    toggleLabel: 'PT',
    'nav.download': 'Download',
    'nav.features': 'Features',
    'nav.install': 'Install',
    'hero.pillLoading': 'Fetching latest release…',
    'hero.pillReady': '{tag} · Open Source · MIT',
    'hero.pillFallback': 'GitHub Releases · Open Source · MIT',
    'hero.title': 'Orchestrate your AI coding agents on a spatial canvas.',
    'hero.lead':
      'Arrange multiple CLI agents side by side, control who can talk to whom with visual cables, isolate work in Git worktree Floors, and update in-app with Ed25519-signed releases.',
    'download.primary': 'Download for Windows (x64)',
    'download.primaryMetaLoading': 'Fetching latest NSIS installer…',
    'download.primaryMetaFallback': 'Open latest release on GitHub',
    'download.msi': 'MSI Installer',
    'download.allReleases': 'All releases',
    'download.chipUpdater': 'Ed25519 auto-update',
    'download.statusLoading': 'Connecting to the public GitHub Releases API…',
    'download.statusReady': 'Fetched live from GitHub Releases · published {date}',
    'download.statusFallback':
      'Could not reach the GitHub API right now. Buttons link directly to the latest release on GitHub.',
    'details.title': 'Latest published release',
    'details.subtitleLoading': 'Loading details from PatrikMaltacm/maestrinho…',
    'details.subtitleReady': '{name} · published {date}',
    'details.subtitleFallback': 'Browse installers directly on the GitHub Releases page.',
    'details.assetsLoading': 'Direct download links appear as soon as GitHub API responds.',
    'details.assetsFallback': 'Open Releases page to download installers',
    'details.assetNsisKind': 'NSIS installer (recommended · all-in-one)',
    'details.assetMsiKind': 'MSI package (Windows Installer)',
    'details.assetChecksumsKind': 'SHA-256 checksums for installers',
    'details.notesHeading': 'Release notes',
    'details.viewOnGithub': 'View on GitHub →',
    'details.notesLoading': 'Loading release notes…',
    'details.notesEmpty': 'No additional notes for this release.',
    'details.notesFallback': 'Click "View on GitHub →" to read the full release notes.',
    'verify.title': 'Verify integrity (SHA-256)',
    'verify.desc':
      'Run in PowerShell inside your downloads folder and compare with the release SHA256SUMS.txt file.',
    'smartscreen.title': 'Windows SmartScreen notice',
    'smartscreen.desc':
      'Because these open-source installers are currently unsigned, Windows may show “Unknown publisher” on first launch. Click More info → Run anyway. Every build is compiled on GitHub Actions with SHA256SUMS.txt, Build Provenance Attestation, and Ed25519 signatures for in-app updates.',
    'features.title': 'Built for local multi-agent workflows',
    'features.lead':
      'Tauri v2, React 19, and Rust focused on isolation, native Windows performance (ConPTY), and zero lock-in.',
    'features.f1Title': '2D Spatial Canvas & Bands',
    'features.f1Desc':
      'Smooth pan/zoom, minimap, Lift focus mode, lateral Dock, and color-coded Bands that move and frame groups without killing terminals.',
    'features.f2Title': 'Multi-Provider Terminals',
    'features.f2Desc':
      'ConPTY + xterm.js v6 with truecolor for agy, Claude Code, Codex, Gemini CLI, OpenCode, or a local Shell.',
    'features.f3Title': 'Cable ACL & A2A Broker',
    'features.f3Desc':
      'Wire cards together to authorize communication via local IPC, maestrinho-cli, stdio maestrinho-mcp server, and auto-installed skill.',
    'features.f4Title': 'Floors & Floor Landing',
    'features.f4Desc':
      'Isolate tasks in Git worktrees, inspect file-by-file visual diffs, merge (--no-ff, squash, or rebase), or open a PR via gh.',
    'features.f5Title': 'File Tree & Persistent Sessions',
    'features.f5Desc':
      'Live notify-backed explorer, redacted scrollback persistence, and resume via providerSessionId plus auto-configured hooks.',
    'features.f6Title': 'Signed In-App Updates',
    'features.f6Desc':
      'Check and install updates from Settings with Ed25519 cryptographic verification directly against GitHub Releases.',
    'install.title': 'Get started in 3 steps',
    'install.s1Title': 'Download the NSIS installer',
    'install.s1Desc':
      'Use the button above to grab the latest *-setup.exe bundling all 3 binaries.',
    'install.s2Title': 'Install on Windows 10/11 (x64)',
    'install.s2Desc':
      'Run the setup executable (WebView2 Runtime is preinstalled on Windows 11). Close older versions before reinstalling.',
    'install.s3Title': 'Open a project & update in-app',
    'install.s3Desc':
      'Pick a local folder to initialize .maestrinho/. Future releases appear under Settings → Updates.',
    'build.title': 'Or build from source',
    'build.desc':
      'No private signing key is required for local builds (Node.js 20+ and stable Rust).',
    'footer.copy': 'maestrinho · MIT License · Open Source',
    'common.copy': 'Copy',
    'common.copied': 'Copied!',
  },
};

let currentLang = detectInitialLang();
let latestRelease = null;
let fetchFailed = false;

function detectInitialLang() {
  try {
    const saved = window.localStorage.getItem(LANG_KEY);
    if (saved === 'pt' || saved === 'en') {
      return saved;
    }
  } catch {
    // Ignore storage access errors.
  }
  const browserLang = (navigator.language || 'pt').toLowerCase();
  return browserLang.startsWith('pt') ? 'pt' : 'en';
}

function t(key, vars = {}) {
  const dict = I18N[currentLang] || I18N.pt;
  let template = dict[key] ?? I18N.pt[key] ?? key;
  for (const [k, v] of Object.entries(vars)) {
    template = template.replaceAll(`{${k}}`, String(v));
  }
  return template;
}

function safeRepoUrl(candidate, fallback = RELEASES_LATEST_URL) {
  if (typeof candidate === 'string' && ALLOWED_URL_RE.test(candidate)) {
    return candidate;
  }
  return fallback;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '';
  }
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = unitIndex >= 2 ? 2 : 0;
  return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

function formatDate(isoString) {
  if (!isoString) {
    return '';
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return new Intl.DateTimeFormat(currentLang === 'pt' ? 'pt-BR' : 'en-US', {
    dateStyle: 'medium',
  }).format(date);
}

function pickReleaseAssets(assets) {
  const list = Array.isArray(assets) ? assets : [];
  const nsis = list.find(
    (asset) => typeof asset?.name === 'string' && /-setup\.exe$/i.test(asset.name),
  );
  const msi = list.find(
    (asset) => typeof asset?.name === 'string' && /\.msi$/i.test(asset.name),
  );
  const checksums = list.find(
    (asset) =>
      typeof asset?.name === 'string' && /^SHA256SUMS\.txt$/i.test(asset.name),
  );
  return { nsis: nsis || null, msi: msi || null, checksums: checksums || null };
}

function readCachedRelease() {
  try {
    const raw = window.sessionStorage.getItem(CACHE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed.savedAt !== 'number' ||
      Date.now() - parsed.savedAt > CACHE_TTL_MS ||
      !parsed.data
    ) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

function writeCachedRelease(data) {
  try {
    window.sessionStorage.setItem(
      CACHE_KEY,
      JSON.stringify({ savedAt: Date.now(), data }),
    );
  } catch {
    // Ignore storage quota errors.
  }
}

async function fetchLatestRelease() {
  const cached = readCachedRelease();
  if (cached) {
    return cached;
  }

  const response = await fetch(API_LATEST_URL, {
    headers: {
      Accept: 'application/vnd.github+json',
    },
  });

  if (!response.ok) {
    throw new Error(`GitHub API HTTP ${response.status}`);
  }

  const data = await response.json();
  if (!data || typeof data.tag_name !== 'string') {
    throw new Error('Unexpected GitHub release payload');
  }

  writeCachedRelease(data);
  return data;
}

function applyStaticTranslations() {
  document.documentElement.lang = currentLang === 'pt' ? 'pt-BR' : 'en';
  document.title = t('pageTitle');

  const toggle = document.getElementById('lang-toggle');
  if (toggle) {
    toggle.textContent = t('toggleLabel');
  }

  const nodes = document.querySelectorAll('[data-i18n]');
  for (const el of nodes) {
    const key = el.getAttribute('data-i18n');
    if (key) {
      el.textContent = t(key);
    }
  }
}

function renderReleaseAssetsList(assets) {
  const listEl = document.getElementById('release-assets-list');
  if (!listEl) {
    return;
  }
  listEl.replaceChildren();

  const entries = [
    { asset: assets.nsis, kindKey: 'details.assetNsisKind' },
    { asset: assets.msi, kindKey: 'details.assetMsiKind' },
    { asset: assets.checksums, kindKey: 'details.assetChecksumsKind' },
  ].filter((entry) => entry.asset !== null);

  if (entries.length === 0) {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.className = 'asset-row';
    link.href = RELEASES_LATEST_URL;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = t('details.assetsFallback');
    li.appendChild(link);
    listEl.appendChild(li);
    return;
  }

  for (const entry of entries) {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.className = 'asset-row';
    link.href = safeRepoUrl(entry.asset.browser_download_url);
    link.rel = 'noopener noreferrer';

    const main = document.createElement('span');
    main.className = 'asset-main';

    const name = document.createElement('span');
    name.className = 'asset-name';
    name.textContent = entry.asset.name;

    const kind = document.createElement('span');
    kind.className = 'asset-kind';
    kind.textContent = t(entry.kindKey);

    main.appendChild(name);
    main.appendChild(kind);

    const size = document.createElement('span');
    size.className = 'asset-size';
    size.textContent = formatBytes(entry.asset.size);

    link.appendChild(main);
    link.appendChild(size);
    li.appendChild(link);
    listEl.appendChild(li);
  }
}

function renderReleaseState() {
  const versionPills = document.querySelectorAll('[data-release-version]');
  const heroPill = document.getElementById('hero-release-pill');
  const heroPillText = document.getElementById('hero-pill-text');
  const primaryBtn = document.getElementById('download-primary-btn');
  const primaryMeta = document.getElementById('download-primary-meta');
  const msiBtn = document.getElementById('download-msi-btn');
  const msiMeta = document.getElementById('download-msi-meta');
  const checksumsBtn = document.getElementById('download-checksums-btn');
  const allReleasesLink = document.getElementById('all-releases-link');
  const statusEl = document.getElementById('release-status');
  const subtitleEl = document.getElementById('release-subtitle');
  const tagBadge = document.getElementById('release-tag-badge');
  const notesEl = document.getElementById('release-notes');
  const notesLink = document.getElementById('release-notes-link');
  const shaCmdEl = document.getElementById('sha256-cmd');

  if (allReleasesLink) {
    allReleasesLink.href = RELEASES_ALL_URL;
  }

  if (!latestRelease) {
    if (fetchFailed) {
      if (heroPillText) heroPillText.textContent = t('hero.pillFallback');
      if (primaryMeta) primaryMeta.textContent = t('download.primaryMetaFallback');
      if (statusEl) {
        statusEl.textContent = t('download.statusFallback');
        statusEl.className = 'release-status is-fallback';
      }
      if (subtitleEl) subtitleEl.textContent = t('details.subtitleFallback');
      if (notesEl) notesEl.textContent = t('details.notesFallback');
      renderReleaseAssetsList({ nsis: null, msi: null, checksums: null });
    }
    return;
  }

  const tag = latestRelease.tag_name;
  const releaseName = latestRelease.name || `maestrinho ${tag}`;
  const releaseUrl = safeRepoUrl(latestRelease.html_url);
  const published = formatDate(latestRelease.published_at);
  const assets = pickReleaseAssets(latestRelease.assets);

  for (const pill of versionPills) {
    pill.textContent = tag;
  }
  if (tagBadge) {
    tagBadge.textContent = tag;
  }
  if (heroPill) {
    heroPill.href = releaseUrl;
  }
  if (heroPillText) {
    heroPillText.textContent = t('hero.pillReady', { tag });
  }
  if (notesLink) {
    notesLink.href = releaseUrl;
  }

  if (primaryBtn) {
    primaryBtn.href = safeRepoUrl(assets.nsis?.browser_download_url, releaseUrl);
  }
  if (primaryMeta) {
    primaryMeta.textContent = assets.nsis
      ? `${assets.nsis.name} · ${formatBytes(assets.nsis.size)}`
      : `${tag} · ${t('download.primaryMetaFallback')}`;
  }

  if (msiBtn) {
    msiBtn.href = safeRepoUrl(assets.msi?.browser_download_url, releaseUrl);
  }
  if (msiMeta) {
    msiMeta.textContent = assets.msi ? formatBytes(assets.msi.size) : '—';
  }

  if (checksumsBtn) {
    checksumsBtn.href = safeRepoUrl(
      assets.checksums?.browser_download_url,
      releaseUrl,
    );
  }

  if (statusEl) {
    statusEl.textContent = published
      ? t('download.statusReady', { date: published })
      : tag;
    statusEl.className = 'release-status is-ok';
  }

  if (subtitleEl) {
    subtitleEl.textContent = published
      ? t('details.subtitleReady', { name: releaseName, date: published })
      : releaseName;
  }

  if (notesEl) {
    const body =
      typeof latestRelease.body === 'string' ? latestRelease.body.trim() : '';
    notesEl.textContent = body || t('details.notesEmpty');
  }

  if (shaCmdEl) {
    const fileName = assets.nsis?.name || 'maestrinho_*_x64-setup.exe';
    shaCmdEl.textContent = `Get-FileHash .\\${fileName} -Algorithm SHA256`;
  }

  renderReleaseAssetsList(assets);
}

async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
}

function wireCopyButton(buttonId, sourceId) {
  const button = document.getElementById(buttonId);
  const source = document.getElementById(sourceId);
  if (!button || !source) {
    return;
  }
  let resetTimer = null;

  button.addEventListener('click', async () => {
    const text = (source.textContent || '').trim();
    if (!text) {
      return;
    }
    try {
      await copyText(text);
      button.textContent = t('common.copied');
      button.classList.add('is-copied');
      if (resetTimer !== null) {
        clearTimeout(resetTimer);
      }
      resetTimer = setTimeout(() => {
        button.textContent = t('common.copy');
        button.classList.remove('is-copied');
        resetTimer = null;
      }, 2000);
    } catch {
      // Ignore clipboard permission errors.
    }
  });
}

function init() {
  applyStaticTranslations();
  wireCopyButton('copy-sha256-btn', 'sha256-cmd');
  wireCopyButton('copy-build-btn', 'build-cmd');

  const langToggle = document.getElementById('lang-toggle');
  if (langToggle) {
    langToggle.addEventListener('click', () => {
      currentLang = currentLang === 'pt' ? 'en' : 'pt';
      try {
        window.localStorage.setItem(LANG_KEY, currentLang);
      } catch {
        // Ignore storage errors.
      }
      applyStaticTranslations();
      renderReleaseState();
    });
  }

  fetchLatestRelease()
    .then((release) => {
      latestRelease = release;
      fetchFailed = false;
      renderReleaseState();
    })
    .catch(() => {
      fetchFailed = true;
      renderReleaseState();
    });
}

init();
