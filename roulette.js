// Ruleta de premios. El resultado lo decide Supabase; aquí solo se anima.
(function addStyles() {
  const style = document.createElement('style');
  style.textContent = `
    .wheel-overlay { position: fixed; inset: 0; z-index: 20; background: rgba(0,0,0,.85);
      display: flex; overflow-y: auto; padding: 16px; }
    .wheel-panel { margin: auto; width: 100%; max-width: 360px; text-align: center; }
    .wheel-wrap { position: relative; width: min(100%, 45vh, 320px); aspect-ratio: 1; margin: 0 auto; }
    .wheel-wrap::before { content: '▼'; position: absolute; top: -14px; left: 50%;
      transform: translateX(-50%); z-index: 2; font-size: 26px; color: #fff; }
    .wheel { width: 100%; height: 100%; border-radius: 50%; border: 4px solid #fff;
      position: relative; transition: transform 4s cubic-bezier(.15,.8,.15,1); }
    .wheel span { position: absolute; inset: 0; text-align: center; padding-top: 7%;
      font-weight: 800; color: #fff; text-shadow: 0 1px 3px #000; }
    .wheel-legend { text-align: left; font-size: .9rem; }
    .wheel-result { font-size: 1.3rem; font-weight: 800; min-height: 32px; }
  `;
  document.head.appendChild(style);
})();

async function showRoulette(sticker) {
  const forced = currentClient.sticker_prize_enabled && sticker.prize_id;
  if (!currentClient.roulette_enabled && !forced) return;

  const { data: prizes, error } = await sb.from('prizes').select('*')
    .eq('client_id', currentClient.id).order('id');
  if (error || !prizes.length) return console.warn('Sin premios para la ruleta', error);

  // Sticker ganador: muestra el premio directo, sin ruleta
  const special = forced && prizes.find((p) => p.id === sticker.prize_id);
  if (special && await showSpecialPrize(sticker, special)) return;
  if (!currentClient.roulette_enabled) return;

  // Casillas: los premios sorteables más "Sigue participando"
  const slices = prizes.filter((p) => p.odds);
  if (!slices.length) return;
  slices.push({ id: null, title: 'Sigue participando' });
  const angle = 360 / slices.length;
  const colors = ['var(--accent)', '#7c3aed', '#0891b2', '#16a34a', '#db2777', '#ca8a04'];
  const gradient = slices.map((s, i) =>
    `${s.id ? colors[i % colors.length] : '#52525b'} ${i * angle}deg ${(i + 1) * angle}deg`).join(',');

  const overlay = document.createElement('div');
  overlay.className = 'wheel-overlay';
  overlay.innerHTML = `
    <div class="wheel-panel stack">
      <h2>¡Gira la ruleta!</h2>
      <div class="wheel-wrap"><div class="wheel" style="background: conic-gradient(${gradient})">
        ${slices.map((s, i) => `<span style="transform: rotate(${(i + 0.5) * angle}deg)">${i + 1}</span>`).join('')}
      </div></div>
      <ol class="wheel-legend">${slices.map((s) => `<li>${escapeHtml(s.title)}</li>`).join('')}</ol>
      <p class="wheel-result" aria-live="polite"></p>
      <button class="btn primary" type="button">Girar</button>
    </div>`;
  document.body.appendChild(overlay);

  const button = overlay.querySelector('button');
  const result = overlay.querySelector('.wheel-result');
  let done = false;

  button.addEventListener('click', async () => {
    if (done) return overlay.remove();
    button.disabled = true;
    const { data, error: spinError } = await sb.rpc('spin_roulette', { p_sticker_id: String(sticker.id) });
    const finish = (text) => {
      result.textContent = text;
      button.textContent = 'Cerrar';
      button.disabled = false;
      done = true;
    };
    if (spinError) return finish(`Error: ${spinError.message}`);
    if (!data || data.wait) return finish('Todavía no tienes un nuevo giro. Vuelve más tarde.');

    let index = slices.findIndex((s) => s.id === data.prize_id);
    if (index < 0) index = slices.length - 1;
    overlay.querySelector('.wheel').style.transform = `rotate(${360 * 6 - (index + 0.5) * angle}deg)`;

    setTimeout(() => {
      const text = data.prize_id
        ? `🎉 Ganaste: ${data.title}. Código: ${data.code}`
        : 'Sigue participando';
      finish(text);
      const note = document.createElement('p');
      note.textContent = text;
      document.getElementById('match-result').appendChild(note);
    }, 4200);
  });
}

// Devuelve true si mostró la recompensa; false si ya fue canjeada (entonces sigue la ruleta)
async function showSpecialPrize(sticker, prize) {
  const { data: previous, error } = await sb.from('prize_wins')
    .select('prize_title, code, redeemed, prize_id')
    .eq('user_id', currentUser.id)
    .eq('sticker_id', String(sticker.id))
    .eq('forced', true)
    .limit(1);
  if (error) return false;

  let win = previous[0];
  if (win?.redeemed) return false;

  if (!win) {
    const { data, error: rpcError } = await sb.rpc('spin_roulette', { p_sticker_id: String(sticker.id) });
    if (rpcError || !data || !data.prize_id) {
      console.warn('No se pudo entregar el premio', rpcError);
      return false;
    }
    win = { prize_title: data.title, code: data.code, prize_id: data.prize_id };
  }

  const image = prize.id === win.prize_id && prize.image_url;
  const overlay = document.createElement('div');
  overlay.className = 'wheel-overlay';
  overlay.innerHTML = `
    <div class="wheel-panel stack">
      <h2>¡Ganaste un premio!</h2>
      ${image
        ? `<img src="${escapeHtml(image)}" alt="" style="width:100%; max-height:40vh; object-fit:contain">`
        : '<div style="font-size:96px" aria-hidden="true">🎁</div>'}
      <p class="wheel-result">${escapeHtml(win.prize_title)}</p>
      <p>Código: <strong class="claim-code">${escapeHtml(win.code)}</strong></p>
      <p><strong>Toma captura y muestra tu premio al dueño del puesto.</strong></p>
      <button class="btn primary" type="button">Cerrar</button>
    </div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('button').addEventListener('click', () => overlay.remove());
  return true;
}
