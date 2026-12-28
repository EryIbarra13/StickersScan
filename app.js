const SUPABASE_URL = 'https://kpnpirjrtiswgrpavuew.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImtwbnBpcmpydGlzd2dycGF2dWV3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTgzMDU5NjYsImV4cCI6MjExMzg4MTk2Nn0.iNnx9DIQswcGH7m6xHjJYNxzRxUMlR6Dbnjka7kJhDc';

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const views = {
  login: document.getElementById('view-login'),
  register: document.getElementById('view-register'),
  menu: document.getElementById('view-menu'),
  album: document.getElementById('view-album'),
  scan: document.getElementById('view-scan'),
};

let currentClient = null;
let currentUser = null;
let stickersCatalog = [];
let rewardsCatalog = [];
let unlockedIds = new Set();
let cameraStream = null;
let scanLoopId = null;
let scanSession = 0;
let references = [];
let referenceError = '';

const DEBUG = new URLSearchParams(window.location.search).has('debug');
const MATCH_MIN = 0.62;    // parecido mínimo (máximo 1). Súbelo si confunde, bájalo si no detecta
const MATCH_MARGIN = 0.05; // ventaja mínima sobre el segundo modelo más parecido
const MATCH_FRAMES = 3;    // lecturas seguidas que deben coincidir
const SIZE = 32;

// Un "modelo" es un diseño: usa la columna `model` si existe; si no, el título
function modelKey(s) {
  return String(s.model || s.title || s.id).trim().toLowerCase();
}

function getModels() {
  const map = new Map();
  stickersCatalog.forEach((s) => { if (!map.has(modelKey(s))) map.set(modelKey(s), s); });
  return [...map.values()];
}

function getUnlockedModels() {
  return new Set(stickersCatalog.filter((s) => unlockedIds.has(s.id)).map(modelKey));
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function getClientSlug() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('client')) return params.get('client').trim();
  const match = window.location.pathname.match(/\/c\/([^/]+)/);
  return match ? match[1] : 'cliente-1';
}

function showView(name) {
  Object.values(views).forEach((el) => el.classList.add('hidden'));
  views[name].classList.remove('hidden');
  if (name !== 'scan') stopCamera();
}

function applyClientTheme(client) {
  const root = document.documentElement.style;
  if (client.bg_color) root.setProperty('--bg', client.bg_color);
  if (client.card_color) root.setProperty('--card', client.card_color);
  if (client.highlight_color) root.setProperty('--highlight', client.highlight_color);
  document.title = client.name;
  if (client.welcome_text && !document.getElementById('welcome-text')) {
    const welcome = document.createElement('p');
    welcome.id = 'welcome-text';
    welcome.className = 'muted';
    welcome.textContent = client.welcome_text;
    document.getElementById('artist-title-login').after(welcome);
  }
  document.documentElement.style.setProperty('--primary', client.primary_color || '#18181b');
  document.documentElement.style.setProperty('--accent', client.accent_color || '#f97316');
  document.getElementById('artist-title-login').textContent = client.name;
  document.getElementById('artist-title-menu').textContent = client.name;
  document.getElementById('album-title').textContent = `Álbum · ${client.name}`;

  [document.getElementById('login-logo'), document.getElementById('menu-logo')].forEach((img) => {
    if (client.logo_url) {
      img.src = client.logo_url;
      img.classList.remove('hidden');
    } else {
      img.classList.add('hidden');
    }
  });
}

async function loadClientAndCatalog() {
  const slug = getClientSlug();
  const { data: client, error } = await sb
    .from('clients')
    .select('*')
    .eq('slug', slug)
    .single();

  if (error || !client) {
    document.getElementById('auth-msg').textContent = `No se encontró el artista "${slug}".`;
    return;
  }

  currentClient = client;
  applyClientTheme(client);

  const { data: stickers } = await sb
    .from('stickers')
    .select('*')
    .eq('client_id', client.id)
    .order('created_at', { ascending: true });

  stickersCatalog = stickers || [];

  const { data: rewards } = await sb
    .from('rewards')
    .select('*')
    .eq('client_id', client.id)
    .order('required_stickers', { ascending: true });

  rewardsCatalog = rewards || [];
}

async function loadUnlocked() {
  unlockedIds = new Set();
  if (!currentUser || !currentClient) return;

  const { data } = await sb
    .from('user_unlocked_stickers')
    .select('sticker_id')
    .eq('user_id', currentUser.id)
    .eq('client_id', currentClient.id);

  (data || []).forEach((row) => unlockedIds.add(row.sticker_id));
}

function getLoyaltySummary() {
  const totalStickers = getModels().length;
  const unlockedCount = getUnlockedModels().size;

  const effectiveRewards = rewardsCatalog.length
    ? rewardsCatalog
    : totalStickers > 0
      ? [{
          id: 'default-full-set',
          title: 'Recompensa de coleccionista',
          badge_name: 'Cliente Valioso',
          required_stickers: totalStickers,
        }]
      : [];

  const earnedRewards = effectiveRewards.filter((r) => unlockedCount >= r.required_stickers);
  const nextReward = effectiveRewards.find((r) => unlockedCount < r.required_stickers) || null;
  const goalTarget = nextReward
    ? nextReward.required_stickers
    : effectiveRewards[effectiveRewards.length - 1]?.required_stickers || totalStickers || 1;

  const pct = Math.min(100, Math.round((unlockedCount / Math.max(1, goalTarget)) * 100));
  const isValuedClient = earnedRewards.length > 0 || (totalStickers > 0 && unlockedCount >= totalStickers);
  const activeBadge = earnedRewards[earnedRewards.length - 1]?.badge_name || 'Cliente Valioso';

  const shortUser = (currentUser?.id || 'USER').slice(0, 6).toUpperCase();
  const slug = (currentClient?.slug || 'ART').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const claimCode = `VIP-${slug}-${shortUser}-${unlockedCount}`;

  return {
    totalStickers,
    unlockedCount,
    effectiveRewards,
    earnedRewards,
    nextReward,
    goalTarget,
    pct,
    isValuedClient,
    activeBadge,
    claimCode,
  };
}

function ensureLoyaltyBox() {
  let box = document.getElementById('loyalty-summary');
  if (box) return box;

  const grid = document.getElementById('album-grid');
  box = document.createElement('section');
  box.id = 'loyalty-summary';
  box.className = 'loyalty-box';
  grid.parentNode.insertBefore(box, grid);
  return box;
}

function renderLoyaltyBox(summary) {
  const box = ensureLoyaltyBox();
  const statusText = summary.nextReward
    ? `Te faltan ${summary.nextReward.required_stickers - summary.unlockedCount} modelo(s) para: ${summary.nextReward.title}`
    : summary.earnedRewards.length
      ? `¡Meta completada! Recompensa activa: ${summary.earnedRewards[summary.earnedRewards.length - 1].title}`
      : 'Agrega metas en la tabla rewards para activar recompensas.';

  const pillsHtml = summary.effectiveRewards.map((reward) => {
    const earned = summary.unlockedCount >= reward.required_stickers;
    return `
      <span class="reward-pill ${earned ? 'earned' : ''}">
        ${earned ? '✓' : '○'} ${reward.required_stickers} modelos · ${reward.title}
      </span>
    `;
  }).join('');

  box.innerHTML = `
    <div class="loyalty-header">
      <strong>Programa de cliente frecuente</strong>
      <span class="vip-badge ${summary.isValuedClient ? '' : 'locked'}">
        ${summary.isValuedClient ? `★ ${summary.activeBadge}` : 'En progreso'}
      </span>
    </div>
    <div class="progress-track" aria-hidden="true">
      <div class="progress-fill" style="width: ${summary.pct}%"></div>
    </div>
    <small class="muted">${statusText}</small>
    ${pillsHtml ? `<div class="rewards-list">${pillsHtml}</div>` : ''}
    ${summary.isValuedClient ? `
      <div class="claim-code">
        Código para mostrar al artista: <strong>${summary.claimCode}</strong>
      </div>
    ` : ''}
  `;
}

function renderAlbum() {
  const grid = document.getElementById('album-grid');
  const progress = document.getElementById('album-progress');
  const summary = getLoyaltySummary();

  progress.textContent = `${summary.unlockedCount} / ${summary.totalStickers} desbloqueados`;
  renderLoyaltyBox(summary);

  const owned = getUnlockedModels();
  grid.innerHTML = getModels().map((sticker) => {
    const isUnlocked = owned.has(modelKey(sticker));
    return `
      <article class="sticker-card ${isUnlocked ? 'unlocked' : ''}">
        <img src="${escapeHtml(sticker.image_url)}" alt="${escapeHtml(sticker.title)}" loading="lazy" />
        <strong>${escapeHtml(sticker.title)}</strong>
        <small class="muted">${isUnlocked ? 'Desbloqueado' : 'Bloqueado'}</small>
      </article>
    `;
  }).join('');
}

// Reduce por mitades (evita ruido) y devuelve un vector de color normalizado
function toVector(source, sx, sy, sw, sh) {
  let size = SIZE * 4;
  let canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  let ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, size, size);
  while (size > SIZE) {
    size /= 2;
    const half = document.createElement('canvas');
    half.width = half.height = size;
    ctx = half.getContext('2d', { willReadFrequently: size === SIZE });
    ctx.drawImage(canvas, 0, 0, size, size);
    canvas = half;
  }
  return normalize(ctx.getImageData(0, 0, SIZE, SIZE).data);
}

// Quita el brillo medio y el contraste para tolerar cambios de luz
function normalize(rgba) {
  const v = new Float32Array(SIZE * SIZE * 3);
  const mean = [0, 0, 0];
  for (let i = 0; i < SIZE * SIZE; i++) {
    for (let c = 0; c < 3; c++) mean[c] += rgba[i * 4 + c] / (SIZE * SIZE);
  }
  let norm = 0;
  for (let i = 0; i < SIZE * SIZE; i++) {
    for (let c = 0; c < 3; c++) {
      const d = rgba[i * 4 + c] - mean[c];
      v[i * 3 + c] = d;
      norm += d * d;
    }
  }
  norm = Math.sqrt(norm) || 1;
  return v.map((d) => d / norm);
}

function similarity(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

// Calcula las referencias desde las imágenes del catálogo (ya no usa visual_hash)
async function loadReferences() {
  referenceError = stickersCatalog.length ? '' : 'el catálogo llegó vacío (revisa client_id y las políticas RLS de stickers)';
  const results = await Promise.all(stickersCatalog.map(async (sticker) => {
    try {
      const res = await fetch(sticker.image_url, { mode: 'cors', cache: 'reload' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const img = await createImageBitmap(await res.blob());
      const side = Math.max(img.width, img.height);
      const square = document.createElement('canvas');
      square.width = square.height = side;
      const ctx = square.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, side, side);
      ctx.drawImage(img, (side - img.width) / 2, (side - img.height) / 2);
      return { sticker, vector: toVector(square, 0, 0, side, side) };
    } catch (err) {
      console.warn('No se pudo leer la imagen de', sticker.title, sticker.image_url, err);
      const reason = err.name === 'TypeError' ? 'bloqueada por CORS o dirección inaccesible' : err.message;
      referenceError = `${sticker.title}: ${reason}. URL: ${sticker.image_url}`;
      return null;
    }
  }));
  references = results.filter(Boolean);
}

// Compara solo lo que está dentro del recuadro guía (70% del cuadrado visible)
function findMatch(video) {
  const guide = Math.min(video.videoWidth, video.videoHeight) * 0.7;
  const best = new Map();
  for (const scale of [1.1, 0.95, 0.8]) {
    for (const dx of [-0.06, 0, 0.06]) {
      for (const dy of [-0.06, 0, 0.06]) {
        const side = guide * scale;
        const x = (video.videoWidth - side) / 2 + dx * guide;
        const y = (video.videoHeight - side) / 2 + dy * guide;
        const vector = toVector(video, x, y, side, side);
        for (const ref of references) {
          const score = similarity(vector, ref.vector);
          const key = modelKey(ref.sticker);
          if (!best.has(key) || score > best.get(key).score) {
            best.set(key, { key, sticker: ref.sticker, score });
          }
        }
      }
    }
  }
  const [first, second] = [...best.values()].sort((a, b) => b.score - a.score);
  const ok = !!first && first.score >= MATCH_MIN
    && first.score - (second ? second.score : 0) >= MATCH_MARGIN;
  return { first, ok };
}

async function unlockSticker(sticker) {
  stopCamera();
  const alreadyOwned = getUnlockedModels().has(modelKey(sticker));
  const { error } = alreadyOwned ? {} : await sb.from('user_unlocked_stickers').insert({
    user_id: currentUser.id,
    client_id: currentClient.id,
    sticker_id: sticker.id,
  });

  if (error && error.code !== '23505') {
    document.getElementById('scan-status').textContent = `Error: ${error.message}`;
    return;
  }

  if (!alreadyOwned) unlockedIds.add(sticker.id);
  const summary = getLoyaltySummary();
  const rewardNotice = summary.nextReward
    ? `Te faltan ${summary.nextReward.required_stickers - summary.unlockedCount} para "${escapeHtml(summary.nextReward.title)}".`
    : `¡Ya eres ${summary.activeBadge}! Código: ${summary.claimCode}`;

  const box = document.getElementById('match-result');
  box.classList.remove('hidden');
  box.innerHTML = `
    <strong>${alreadyOwned ? 'Ya tenías este modelo:' : '¡Desbloqueado!'} ${escapeHtml(sticker.title)}</strong>
    <p class="muted">Progreso: ${summary.unlockedCount} / ${summary.totalStickers} · ${rewardNotice}</p>
    <div class="row-actions">
      <button class="btn primary" id="open-album-from-scan">Ver álbum y recompensas</button>
    </div>
  `;
  document.getElementById('open-album-from-scan').addEventListener('click', () => {
    renderAlbum();
    showView('album');
  });
  document.getElementById('scan-status').textContent = `Coincidencia con ${sticker.title}.`;
  await showRoulette(sticker);
}

async function startCamera() {
  stopCamera();
  const session = scanSession;
  document.getElementById('match-result').classList.add('hidden');
  const status = document.getElementById('scan-status');

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    if (session !== scanSession) return stream.getTracks().forEach((t) => t.stop());
    cameraStream = stream;
    const video = document.getElementById('camera-video');
    video.srcObject = stream;
    await video.play();

    status.textContent = 'Preparando catálogo...';
    if (!references.length) await loadReferences();
    if (session !== scanSession) return;
    if (!references.length) {
      status.textContent = `No se pudieron leer las imágenes. ${referenceError}`;
      return;
    }
    status.textContent = 'Centra el sticker dentro del recuadro';

    let lastKey = null;
    let streak = 0;
    const tick = async () => {
      if (session !== scanSession) return;
      if (video.readyState >= 2 && video.videoWidth) {
        const { first, ok } = findMatch(video);
        streak = ok ? (first.key === lastKey ? streak + 1 : 1) : 0;
        lastKey = ok ? first.key : null;
        if (DEBUG && first) status.textContent = `${first.sticker.title}: ${first.score.toFixed(2)}`;
        if (streak >= MATCH_FRAMES) {
          await unlockSticker(first.sticker);
          return;
        }
      }
      scanLoopId = setTimeout(tick, 300);
    };
    tick();
  } catch (err) {
    status.textContent = `No se pudo abrir la cámara (${err.message}). Revisa los permisos y usa HTTPS.`;
  }
}

function stopCamera() {
  scanSession++;
  if (scanLoopId) clearTimeout(scanLoopId);
  scanLoopId = null;
  if (cameraStream) {
    cameraStream.getTracks().forEach((t) => t.stop());
    cameraStream = null;
  }
}

document.getElementById('go-register').addEventListener('click', () => showView('register'));
document.getElementById('back-login').addEventListener('click', () => showView('login'));
document.querySelectorAll('.back-menu').forEach((btn) =>
  btn.addEventListener('click', () => showView('menu'))
);

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;
  const { data, error } = await sb.auth.signInWithPassword({ email, password });

  if (error) {
    document.getElementById('auth-msg').textContent = error.message;
    return;
  }
  currentUser = data.user;
  document.getElementById('user-badge').textContent = currentUser.email;
  await loadUnlocked();
  showView('menu');
});

document.getElementById('register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = document.getElementById('reg-name').value.trim();
  const email = document.getElementById('reg-email').value.trim();
  const password = document.getElementById('reg-password').value;

  const { error } = await sb.auth.signUp({
    email,
    password,
    options: { data: { display_name: name } },
  });

  document.getElementById('reg-msg').textContent = error
    ? error.message
    : 'Registro exitoso. Ya puedes iniciar sesión.';
});

document.getElementById('btn-logout').addEventListener('click', async () => {
  await sb.auth.signOut();
  currentUser = null;
  showView('login');
});

document.getElementById('btn-album').addEventListener('click', async () => {
  await loadUnlocked();
  renderAlbum();
  showView('album');
});

document.getElementById('btn-scan').addEventListener('click', () => {
  showView('scan');
  startCamera();
});

document.getElementById('toggle-camera').addEventListener('click', startCamera);

document.getElementById('manual-match-btn').classList.add('hidden'); // desactivado: permitía girar sin escanear
document.getElementById('manual-match-btn').addEventListener('click', async () => {
  if (!stickersCatalog.length) return alert('Aún no hay stickers en este artista.');
  const owned = getUnlockedModels();
  const next = getModels().find((s) => !owned.has(modelKey(s))) || stickersCatalog[0];
  await unlockSticker(next);
});

(async function init() {
  await loadClientAndCatalog();
  const { data } = await sb.auth.getSession();
  if (data.session?.user) {
    currentUser = data.session.user;
    document.getElementById('user-badge').textContent = currentUser.email;
    await loadUnlocked();
    showView('menu');
  } else {
    showView('login');
  }
})();