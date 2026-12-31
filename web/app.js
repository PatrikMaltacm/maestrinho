const REPO_OWNER = 'PatrikMaltacm';
const REPO_NAME = 'maestrinho';
const API_LATEST_URL = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const RELEASES_LATEST_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const ALLOWED_URL_RE = new RegExp(
  `^https://github\\.com/${REPO_OWNER}/${REPO_NAME}/`,
);

const CACHE_KEY = 'maestrinho_latest_release_v1';
const CACHE_TTL_MS = 5 * 60 * 1000;
const LANG_KEY = 'maestrinho_web_lang';

const I18N = {
  pt: {
    pageTitle: 'maestrinho — Download',
    toggleLabel: 'EN',
    'nav.features': 'Recursos',
    'hero.pillReady': '{tag} · Open Source',
    'hero.pillFallback': 'Open Source · MIT',
    'hero.title': 'Orquestre agentes de código em um canvas espacial.',
    'hero.lead':
      'Organize múltiplos agentes lado a lado, conecte quem pode conversar com quem e trabalhe em branches isoladas sem perder o contexto.',
    'download.primary': 'Baixar para Windows',
    'download.primaryMetaFallback': 'Windows 10/11 (64-bit)',
    'download.platform': 'Windows 10/11 (x64)',
    'download.msi': 'Versão MSI',
    'download.allReleases': 'Todas as versões',
    'download.hint':
      'No primeiro uso no Windows, clique em Mais informações → Executar assim mesmo.',
    'features.title': 'Tudo o que você precisa para trabalhar com múltiplos agentes',
    'features.f1Title': 'Canvas espacial e Bands',
    'features.f1Desc':
      'Organize agentes, terminais e notas livremente em 2D e agrupe cada frente de trabalho.',
    'features.f2Title': 'Seus agentes favoritos juntos',
    'features.f2Desc':
      'Use Antigravity, Claude Code, Codex, Gemini CLI, OpenCode ou terminal local no mesmo espaço.',
    'features.f3Title': 'Comunicação visual entre agentes',
    'features.f3Desc':
      'Conecte cards com cabos para definir quem pode conversar e delegar tarefas para quem.',
    'features.f4Title': 'Branches isoladas (Floors)',
    'features.f4Desc':
      'Trabalhe em paralelo sem misturar mudanças, revise o diff visual e abra PR em 1 clique.',
    'features.f5Title': 'Arquivos e histórico preservados',
    'features.f5Desc':
      'Navegue pelos arquivos do projeto em tempo real e retome suas conversas ao reabrir o app.',
    'features.f6Title': 'Notas e papéis reutilizáveis',
    'features.f6Desc':
      'Mantenha checklists em Markdown no canvas e configure papéis prontos para cada agente.',
    'footer.copy': 'maestrinho · Open Source (MIT)',
  },
  en: {
    pageTitle: 'maestrinho — Download',
    toggleLabel: 'PT',
    'nav.features': 'Features',
    'hero.pillReady': '{tag} · Open Source',
    'hero.pillFallback': 'Open Source · MIT',
    'hero.title': 'Orchestrate coding agents on a spatial canvas.',
    'hero.lead':
      'Arrange multiple agents side by side, connect who can talk to whom, and work on isolated branches without losing context.',
    'download.primary': 'Download for Windows',
    'download.primaryMetaFallback': 'Windows 10/11 (64-bit)',
    'download.platform': 'Windows 10/11 (x64)',
    'download.msi': 'MSI version',
    'download.allReleases': 'All versions',
    'download.hint':
      'On first launch on Windows, click More info → Run anyway.',
    'features.title': 'Everything you need to work with multiple agents',
    'features.f1Title': 'Spatial canvas & Bands',
    'features.f1Desc':
      'Arrange agents, terminals, and notes freely in 2D and group each workstream.',
    'features.f2Title': 'Your favorite agents together',
    'features.f2Desc':
      'Run Antigravity, Claude Code, Codex, Gemini CLI, OpenCode, or a local terminal in one place.',
    'features.f3Title': 'Visual agent communication',
    'features.f3Desc':
      'Connect cards with cables to choose who can chat and hand off tasks to whom.',
    'features.f4Title': 'Isolated branches (Floors)',
    'features.f4Desc':
      'Work in parallel without mixing changes, inspect visual diffs, and open PRs in one click.',
    'features.f5Title': 'Files and history preserved',
    'features.f5Desc':
      'Browse project files in real time and pick up conversations right where you left off.',
    'features.f6Title': 'Notes and reusable roles',
    'features.f6Desc':
      'Keep Markdown checklists on the canvas and set up ready-to-use roles for each agent.',
    'footer.copy': 'maestrinho · Open Source (MIT)',
  },
};

let currentLang = detectInitialLang();
let latestRelease = null;

function detectInitialLang() {
  try {
    const saved = window.localStorage.getItem(LANG_KEY);
    if (saved === 'pt' || saved === 'en') {
      return saved;
    }
  } catch {
    // Ignore storage access errors.
  }
  return (navigator.language || 'pt').toLowerCase().startsWith('pt') ? 'pt' : 'en';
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
  return `${value.toFixed(unitIndex >= 2 ? 2 : 0)} ${units[unitIndex]}`;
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
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const data = await response.json();
  if (!data || typeof data.tag_name !== 'string') {
    throw new Error('Unexpected payload');
  }
  writeCachedRelease(data);
  return data;
}

function applyTranslations() {
  document.documentElement.lang = currentLang === 'pt' ? 'pt-BR' : 'en';
  document.title = t('pageTitle');

  const toggle = document.getElementById('lang-toggle');
  if (toggle) {
    toggle.textContent = t('toggleLabel');
  }

  for (const el of document.querySelectorAll('[data-i18n]')) {
    const key = el.getAttribute('data-i18n');
    if (key) {
      el.textContent = t(key);
    }
  }
}

function renderRelease() {
  if (!latestRelease) {
    return;
  }

  const tag = latestRelease.tag_name;
  const releaseUrl = safeRepoUrl(latestRelease.html_url);
  const assets = Array.isArray(latestRelease.assets) ? latestRelease.assets : [];
  const nsis = assets.find(
    (asset) => typeof asset?.name === 'string' && /-setup\.exe$/i.test(asset.name),
  );
  const msi = assets.find(
    (asset) => typeof asset?.name === 'string' && /\.msi$/i.test(asset.name),
  );

  for (const pill of document.querySelectorAll('[data-release-version]')) {
    pill.textContent = tag;
  }

  const heroPill = document.getElementById('hero-release-pill');
  const heroPillText = document.getElementById('hero-pill-text');
  if (heroPill) heroPill.href = releaseUrl;
  if (heroPillText) heroPillText.textContent = t('hero.pillReady', { tag });

  const primaryBtn = document.getElementById('download-primary-btn');
  const primaryMeta = document.getElementById('download-primary-meta');
  if (primaryBtn) {
    primaryBtn.href = safeRepoUrl(nsis?.browser_download_url, releaseUrl);
  }
  if (primaryMeta) {
    const size = nsis ? formatBytes(nsis.size) : '';
    primaryMeta.textContent = size ? `${tag} · ${size}` : tag;
  }

  const msiBtn = document.getElementById('download-msi-btn');
  if (msiBtn) {
    msiBtn.href = safeRepoUrl(msi?.browser_download_url, releaseUrl);
  }
}

function init() {
  applyTranslations();

  const langToggle = document.getElementById('lang-toggle');
  if (langToggle) {
    langToggle.addEventListener('click', () => {
      currentLang = currentLang === 'pt' ? 'en' : 'pt';
      try {
        window.localStorage.setItem(LANG_KEY, currentLang);
      } catch {
        // Ignore storage errors.
      }
      applyTranslations();
      renderRelease();
    });
  }

  fetchLatestRelease()
    .then((release) => {
      latestRelease = release;
      renderRelease();
    })
    .catch(() => {
      // Keep direct fallback links to GitHub Releases.
    });
}

init();
