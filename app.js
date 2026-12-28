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
  const totalStickers = stickersCatalog.length;
  const unlockedCount = unlockedIds.size;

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
    ? `Te faltan ${summary.nextReward.required_stickers - summary.unlockedCount} sticker(s) para: ${summary.nextReward.title}`
    : summary.earnedRewards.length
      ? `¡Meta completada! Recompensa activa: ${summary.earnedRewards[summary.earnedRewards.length - 1].title}`
      : 'Agrega metas en la tabla rewards para activar recompensas.';

  const pillsHtml = summary.effectiveRewards.map((reward) => {
    const earned = summary.unlockedCount >= reward.required_stickers;
    return `
      <span class="reward-pill ${earned ? 'earned' : ''}">
        ${earned ? '✓' : '○'} ${reward.required_stickers} stickers · ${reward.title}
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

  grid.innerHTML = stickersCatalog.map((sticker) => {
    const isUnlocked = unlockedIds.has(sticker.id);
    return `
      <article class="sticker-card ${isUnlocked ? 'unlocked' : ''}">
        <img src="${sticker.image_url}" alt="${sticker.title}" loading="lazy" />
        <strong>${sticker.title}</strong>
        <small class="muted">${isUnlocked ? 'Desbloqueado · Cuenta para meta' : 'Bloqueado'}</small>
      </article>
    `;
  }).join('');
}

async function computeDHashFromCanvas(sourceCanvas) {
  const c = document.createElement('canvas');
  c.width = 9;
  c.height = 8;
  const ctx = c.getContext('2d');
  ctx.drawImage(sourceCanvas, 0, 0, 9, 8);
  const { data } = ctx.getImageData(0, 0, 9, 8);

  const gray = [];
  for (let i = 0; i < data.length; i += 4) {
    gray.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
  }

  let bits = '';
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      bits += gray[y * 9 + x] > gray[y * 9 + x + 1] ? '1' : '0';
    }
  }
  return bits;
}

function hammingDistance(a, b) {
  if (!a || !b || a.length !== b.length) return 999;
  let dist = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) dist++;
  return dist;
}

async function unlockSticker(sticker) {
  stopCamera();
  const { error } = await sb.from('user_unlocked_stickers').insert({
    user_id: currentUser.id,
    client_id: currentClient.id,
    sticker_id: sticker.id,
  });

  if (error && !error.message.includes('duplicate')) {
    document.getElementById('scan-status').textContent = `Error: ${error.message}`;
    return;
  }

  unlockedIds.add(sticker.id);
  const summary = getLoyaltySummary();
  const rewardNotice = summary.nextReward
    ? `Te faltan ${summary.nextReward.required_stickers - summary.unlockedCount} para "${summary.nextReward.title}".`
    : `¡Ya eres ${summary.activeBadge}! Código: ${summary.claimCode}`;

  const box = document.getElementById('match-result');
  box.classList.remove('hidden');
  box.innerHTML = `
    <strong>¡Desbloqueado! ${sticker.title}</strong>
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
}

async function startCamera() {
  stopCamera();
  document.getElementById('match-result').classList.add('hidden');
  const status = document.getElementById('scan-status');

  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    });
    const video = document.getElementById('camera-video');
    video.srcObject = cameraStream;
    await video.play();
    status.textContent = 'Escaneando solo el catálogo de este artista...';

    const canvas = document.getElementById('frame-canvas');
    const ctx = canvas.getContext('2d');

    const tick = async () => {
      if (!cameraStream) return;
      if (video.readyState >= 2) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0);
        const frameHash = await computeDHashFromCanvas(canvas);

        const candidates = stickersCatalog.filter((s) => s.visual_hash);
        let best = null;
        let bestDist = 999;
        for (const s of candidates) {
          const d = hammingDistance(frameHash, s.visual_hash);
          if (d < bestDist) {
            bestDist = d;
            best = s;
          }
        }
        if (best && bestDist <= 12) {
          await unlockSticker(best);
          return;
        }
      }
      scanLoopId = setTimeout(tick, 500);
    };
    tick();
  } catch (err) {
    status.textContent = `No se pudo abrir la cámara (${err.message}). Usa "Probar / Respaldo".`;
  }
}

function stopCamera() {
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

document.getElementById('manual-match-btn').addEventListener('click', async () => {
  if (!stickersCatalog.length) return alert('Aún no hay stickers en este artista.');
  const next = stickersCatalog.find((s) => !unlockedIds.has(s.id)) || stickersCatalog[0];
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