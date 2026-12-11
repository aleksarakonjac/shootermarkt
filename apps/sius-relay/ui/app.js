// GUI for the SIUS operator. All work happens in Rust (src-tauri/src/relay.rs); this only shows state.
const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);

const PHASE = { qual: 'Kvalifikacije', final: 'Finale' };
const CATEGORY = { senior: 'Seniori', junior: 'Juniori', mladji_junior: 'Mlađi juniori', kadet: 'Kadeti' };
let competitions = [];
let received = 0; // results Relay holds from SiusRank
let settingsLoaded = false;
let currentId = null;
let sending = false;

function toast(text, err = false) {
  const t = $('toast');
  t.textContent = text;
  t.className = err ? 'err' : '';
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), err ? 6000 : 3000);
}

const ago = (at, now) => {
  if (!at) return null;
  const s = Math.max(0, now - at);
  return s < 60 ? `pre ${s} s` : `pre ${Math.round(s / 60)} min`;
};

function light(id, cls, text) {
  $(id).className = `light ${cls}`;
  $(`t-${id.slice(2)}`).textContent = text;
  $(`t-${id.slice(2)}`).title = text;
}

function cell(text, cls) {
  const td = document.createElement('td');
  td.textContent = text ?? '—';
  if (cls) td.className = cls;
  return td;
}

function render(st) {
  const s = st.settings;
  currentId = s.competitionId;
  received = st.units + st.shooters;
  sending = Boolean(s.competitionId && st.pushOkAt && st.now - st.pushOkAt < 300);
  if (!settingsLoaded) {
    const f = $('settings');
    f.server.value = s.server;
    f.host.value = s.host;
    f.port.value = s.port;
    f.mqttPort.value = s.mqttPort;
    f.siusdataPort.value = s.siusdataPort;
    f.dump.checked = s.dump;
    $('token').placeholder = s.hasToken ? 'sačuvan — upiši novi samo za promenu' : 'token dobijaš od admina sajta';
    $('dump-path').textContent = `Fajl: ${st.dumpPath}`;
    settingsLoaded = true;
    if (!s.hasToken) $('settings-box').open = true;
  }

  // SiusRank
  if (st.siusConnected) {
    const last = ago(st.lastMsgAt, st.now);
    light('l-sius', 'ok', last ? `povezan, poslednja poruka ${last}` : `povezan (${s.host}:${s.port}), čekam podatke`);
  } else {
    light('l-sius', 'bad', `nije povezan — uključi ODF dugme u SiusRank-u${st.siusError ? ' (' + st.siusError + ')' : ''}`);
  }

  // MQTT: every shooter live, whatever is open in SiusRank (ODF stays the official source)
  if (s.mqttPort === 0) light('l-mqtt', 'warn', 'isključeno — uživo samo grupe otvorene u SiusRank-u');
  else if (st.mqttConnected) {
    const last = ago(st.mqttMsgAt, st.now);
    if (!last) light('l-mqtt', 'warn', 'nema hitaca — proveri da je MQTT dugme u SiusRank-u uključeno');
    else light('l-mqtt', 'ok', `${st.shooters} strelaca, poslednji hitac ${last}`);
  } else light('l-mqtt', 'bad', `nije povezan${st.mqttError ? ': ' + st.mqttError : ''} — ODF i dalje radi`);

  // SiusData: second source for phases SiusRank does not have active; the operator switches it off if it causes trouble
  $('sd-on').checked = s.siusdata;
  if (!s.siusdata) light('l-sd', 'off', 'isključeno');
  else if (st.sdConnected) {
    const last = ago(st.sdMsgAt, st.now);
    light('l-sd', last ? 'ok' : 'warn', last ? `${st.sdLanes} linija, ${st.sdShots} hitaca, poslednji ${last}` : `povezan (${s.host}:${s.siusdataPort}), čekam hitce`);
  } else light('l-sd', 'bad', `nije povezan${st.sdError ? ': ' + st.sdError : ''} — SiusRank radi i bez ovoga`);

  // Site
  if (!s.hasToken) light('l-site', 'bad', 'nema tokena (Podešavanja)');
  else if (!s.competitionId) light('l-site', 'warn', 'izaberi takmičenje');
  else if (st.pushError) light('l-site', 'bad', st.pushError);
  else if (st.pushOkAt) light('l-site', 'ok', `poslato ${ago(st.pushOkAt, st.now)}`);
  else light('l-site', 'warn', 'čekam prvo slanje');

  // Entry list: groups known to the site (its reply says so, also after a restart)
  const loaded = st.server?.startList ?? 0;
  if (!$('drop').classList.contains('busy')) {
    $('drop').classList.toggle('done', loaded > 0);
    $('start-title').textContent = !s.competitionId ? 'Prvo izaberi takmičenje' : loaded ? `Prijave učitane: ${loaded} strelaca. Prevuci nov fajl za izmenu.` : 'Prevuci ovde tabelu prijava';
  }

  const cur = $('current');
  cur.textContent = s.competitionId ? `${s.competitionName ?? 'Takmičenje'} (#${s.competitionId})` : 'Nije izabrano — rezultati se ne šalju.';
  cur.className = s.competitionId ? 'current' : 'current none';
  $('comp-stop').hidden = !s.competitionId;

  // Units the site has stored
  const units = st.server?.units ?? [];
  const body = $('units');
  body.replaceChildren();
  if (units.length === 0) {
    const tr = document.createElement('tr');
    const td = cell('Još ništa nije stiglo.', 'muted');
    td.colSpan = 5;
    tr.append(td);
    body.append(tr);
  }
  for (const u of [...units].sort((a, b) => `${a.discipline}${a.category}${a.phase}`.localeCompare(`${b.discipline}${b.category}${b.phase}`))) {
    const tr = document.createElement('tr');
    const badge = document.createElement('span');
    badge.className = `badge ${u.status}`;
    badge.textContent = u.status;
    const st = cell('');
    st.append(badge);
    tr.append(cell(u.discipline ?? '?'), cell(CATEGORY[u.category] ?? u.category), cell(PHASE[u.phase] ?? u.phase), st, cell(u.shooters, 'num'));
    body.append(tr);
  }
  $('local').textContent = `Sa SiusRank-a: ${st.units} rang lista, ${st.messages} poruka ukupno${st.pending ? `, ${st.pending} čeka slanje` : ''}.`;

  // Issues
  const issues = st.server?.issues ?? [];
  const ul = $('issues');
  ul.replaceChildren();
  if (issues.length === 0) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'Nema poruka.';
    ul.append(li);
  }
  for (const i of issues) {
    const li = document.createElement('li');
    const time = document.createElement('time');
    time.textContent = new Date(i.at.endsWith('Z') ? i.at : `${i.at}Z`).toLocaleTimeString('sr-RS', { hour: '2-digit', minute: '2-digit' });
    li.append(time, i.message);
    ul.append(li);
  }
}

async function tick() {
  try {
    render(await invoke('status'));
  } catch (e) {
    console.error(e);
  }
}

function fmtDate(d) {
  const [y, m, day] = d.split('-');
  return `${day}.${m}.${y}.`;
}

async function loadCompetitions() {
  const btn = $('comp-refresh');
  btn.disabled = true;
  try {
    const data = await invoke('list_competitions');
    competitions = data.competitions;
    const sel = $('comp-select');
    sel.replaceChildren(new Option(competitions.length ? '— izaberi takmičenje —' : '— nema takmičenja u kalendaru —', ''));
    for (const c of competitions) {
      const when = c.dateEnd && c.dateEnd !== c.date ? `${fmtDate(c.date)} – ${fmtDate(c.dateEnd)}` : fmtDate(c.date);
      sel.append(new Option(`${when}  ${c.name}${c.location ? ' · ' + c.location : ''}`, c.id, false, c.id === currentId));
    }
    const country = $('country');
    country.replaceChildren(new Option('— država —', ''));
    for (const k of data.countries) country.append(new Option(k.name, k.id, false, k.code === 'SRB'));
    if (!competitions.length) $('new-form').hidden = false;
  } catch (e) {
    toast(String(e), true);
  } finally {
    btn.disabled = false;
  }
}

function ask(name) {
  const d = $('ask');
  $('ask-text').textContent = `Relay već ima rezultate iz SiusRank-a. Da li su sa takmičenja „${name}“?`;
  d.returnValue = '';
  d.showModal();
  return new Promise((done) => d.addEventListener('close', () => done(d.returnValue), { once: true }));
}

async function select(id, name) {
  let keep = true;
  if (id && id !== currentId && received > 0) {
    // SiusRank results received before this choice may belong to another competition.
    const answer = await ask(name);
    if (!answer) return;
    keep = answer === 'keep';
  }
  if (id !== currentId) $('start-lines').hidden = true; // that report was for the other competition
  try {
    await invoke('select_competition', { id, name, keep });
    toast(id ? `Šaljem za: ${name}` : 'Slanje prekinuto');
    tick();
  } catch (e) {
    toast(String(e), true);
  }
}

$('comp-refresh').onclick = loadCompetitions;
$('comp-use').onclick = () => {
  const c = competitions.find((x) => String(x.id) === $('comp-select').value);
  if (!c) return toast('Izaberi takmičenje iz liste', true);
  select(c.id, c.name);
};
$('comp-stop').onclick = () => select(null, null);
$('new-toggle').onclick = (e) => {
  e.preventDefault();
  $('new-form').hidden = !$('new-form').hidden;
};
$('new-cancel').onclick = () => ($('new-form').hidden = true);

$('new-form').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.dateEnd.value && f.dateEnd.value < f.date.value) return toast('Datum kraja je pre početka', true);
  const competition = {
    name: f.name.value.trim(),
    date: f.date.value,
    dateEnd: f.dateEnd.value || null,
    location: f.location.value.trim() || null,
    countryId: Number(f.countryId.value) || null,
    level: f.level.value,
  };
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const created = await invoke('create_competition', { competition });
    f.hidden = true;
    f.reset();
    await select(created.id, created.name);
    loadCompetitions();
  } catch (err) {
    toast(String(err), true);
  } finally {
    btn.disabled = false;
  }
};

$('settings').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    await invoke('save_settings', { server: f.server.value, token: f.token.value, host: f.host.value, port: Number(f.port.value), mqttPort: Number(f.mqttPort.value), siusdataPort: Number(f.siusdataPort.value), dump: f.dump.checked });
    f.token.value = '';
    settingsLoaded = false;
    toast('Sačuvano');
    await tick();
    loadCompetitions();
  } catch (err) {
    toast(String(err), true);
  }
};

$('sd-on').onchange = async (e) => {
  try {
    await invoke('set_siusdata', { on: e.target.checked });
    toast(e.target.checked ? 'SiusData uključen' : 'SiusData isključen');
    await tick();
  } catch (err) {
    toast(String(err), true);
  }
};

async function uploadStartList(file) {
  if (!file) return;
  if (!currentId) return toast('Prvo izaberi takmičenje', true);
  if (file.size > 4 * 1024 * 1024) return toast('Fajl mora biti manji od 4 MB', true);
  $('drop').classList.add('busy');
  $('start-title').textContent = `Učitavam ${file.name}…`;
  try {
    const r = await invoke('upload_start_list', { name: file.name, bytes: [...new Uint8Array(await file.arrayBuffer())] });
    $('start-lines').replaceChildren(...r.lines.map((l) => Object.assign(document.createElement('li'), { textContent: l })));
    $('start-lines').hidden = false;
    $('drop').classList.add('done');
    toast(`Prijave učitane: ${r.count} strelaca`);
  } catch (e) {
    toast(String(e), true);
  } finally {
    $('drop').classList.remove('busy');
    $('start-file').value = '';
    tick();
  }
}
$('start-file').onchange = (e) => uploadStartList(e.target.files[0]);
// A file dropped beside the box must not replace the app's page.
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => e.preventDefault());
$('drop').ondragover = () => $('drop').classList.add('over');
$('drop').ondragleave = () => $('drop').classList.remove('over');
$('drop').ondrop = (e) => {
  $('drop').classList.remove('over');
  uploadStartList(e.dataTransfer.files[0]);
};

// Updates: offered, never installed on their own — a restart in the middle of a match is the operator's call.
let updateVersion = null;
let updateLater = null; // version the operator put off; asked again on the next start
let updateSure = false;

function offerUpdate() {
  updateSure = false;
  $('update').hidden = !updateVersion || updateVersion === updateLater;
  $('update-text').textContent = `Dostupna je nova verzija (${updateVersion}).`;
  $('update-btn').textContent = 'Ažuriraj';
}
async function checkUpdate() {
  try {
    const found = await invoke('check_update');
    if (found !== updateVersion && !$('update-btn').disabled) {
      updateVersion = found;
      offerUpdate();
    }
  } catch (e) {
    console.warn('update check', e); // no internet: the relay works on, the next check tries again
  }
}
$('update-later').onclick = () => {
  updateLater = updateVersion;
  offerUpdate();
};
$('update-btn').onclick = async () => {
  if (sending && !updateSure) {
    updateSure = true;
    $('update-text').textContent = 'Rezultati se upravo šalju. Ažuriranje prekida slanje na oko jedan minut, pa se samo nastavlja.';
    $('update-btn').textContent = 'Ipak ažuriraj';
    return;
  }
  $('update-btn').disabled = $('update-later').disabled = true;
  $('update-text').textContent = 'Preuzimam novu verziju, aplikacija će se sama ponovo pokrenuti…';
  try {
    await invoke('install_update');
  } catch (e) {
    offerUpdate();
    toast(String(e), true);
  } finally {
    $('update-btn').disabled = $('update-later').disabled = false;
  }
};
window.__TAURI__.app.getVersion().then((v) => ($('version').textContent = v));
checkUpdate();
setInterval(checkUpdate, 60 * 60 * 1000);

tick();
setInterval(tick, 1000);
invoke('status').then((st) => st.settings.hasToken && loadCompetitions());
