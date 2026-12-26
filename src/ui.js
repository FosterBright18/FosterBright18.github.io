import { C } from './content.js';
const $ = s => document.querySelector(s), COLD = 'Hosted on Render Free Tier. Allow ~45s for server cold-start.';
const li = a => a.map(x => `<li>${x}</li>`).join('');
const a = (h, t) => `<a href="${h}" target="_blank" rel="noopener">${t}</a>`;
const dl = r => `<dl>${r.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
const clean = s => (s && !String(s).includes('PLACEHOLDER') && !String(s).includes('XXX')) ? String(s).trim() : '';
const stripProto = u => String(u || '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
const skills = () => Object.entries(C.skills).map(([k, v]) => `<h3>${k}</h3><p>${v.join(', ')}</p>`).join('');
const verify = () => `<ul>${C.projects.map(p => `<li><b>${p.name}</b><br>${a(p.repo, 'Repository')} ${a(p.demo, 'Live demo')}</li>`).join('')}<li><b>UNOMi Software Update (Emotion Engine)</b><br>${C.unomiVerify}</li></ul>`;

function contactParts(opts = {}) {
  const phone = opts.phone !== undefined ? opts.phone.trim() : (C.phone || '').trim();
  const loc = opts.loc !== undefined ? opts.loc.trim() : (C.resumeLoc || C.loc || '').trim();
  const auth = opts.auth !== undefined ? opts.auth.trim() : clean(C.workAuth);
  const parts = [];
  if (loc) parts.push({ txt: loc });
  if (phone) parts.push({ txt: phone, href: clean(phone) ? `tel:${phone.replace(/[^\d+]/g, '')}` : '' });
  if (C.email) parts.push({ txt: C.email, href: `mailto:${C.email}` });
  if (clean(C.linkedin)) parts.push({ txt: stripProto(C.linkedin), href: C.linkedin });
  if (C.gh) parts.push({ txt: stripProto(C.gh), href: C.gh });
  if (C.site) parts.push({ txt: stripProto(C.site), href: C.site });
  if (auth) parts.push({ txt: auth });
  return parts;
}

export const H = {
  project: p => `<h2>${p.name}</h2><p class="lead">${p.short}</p><p class="mono">${p.stack.join(' / ')}</p>
    <p class="links"><button class="go" data-play="${p.id}">Launch live demo</button>${a(p.repo, 'Repository')}${a(p.demo, 'Open in new tab')}</p>
    <h3>What it does</h3><ul>${li(p.bullets)}</ul>
    <h3>How it is built</h3><p class="mono">${p.flow.join(' &rarr; ')}</p><p>${p.data}</p>${dl(p.challenges)}
    <h3>Tradeoffs and constraints</h3><ul>${li(p.trade)}</ul>${p.cold ? `<p class="note">${COLD}</p>` : ''}
    <h3>What I would improve next</h3><p>${p.next || '[FOSTER TO CONFIRM]'}</p>`,
  job: () => `<h2>${C.job.role}</h2><p class="lead">${C.job.org}</p><p class="mono">${C.job.dates}</p>
    <h3>Why an External Server? (Distributed AI Pipeline)</h3>
    <p>${C.job.context}</p>
    <p class="mono">UE 5.8 C++ Plugin &rarr; Async HTTP/JSON &rarr; Cloud Run FastAPI (Kaldi + INT8 Wav2Vec2 SER) &rarr; IAnimationDataController &rarr; UAnimSequence</p>
    <ul>${li(C.job.architecture)}</ul>
    <h3>Key Engineering Fixes &amp; Stability Work</h3>
    <ul>${li(C.job.fixes)}</ul>
    <h3>Core Contributions</h3>
    <ul>${li(C.job.bullets)}</ul>
    <h3>Demo Videos</h3>
    <div class="list">${C.unomiMedia.map(m => `<button data-media="${m.id}">Watch ${m.slot}: ${m.title}</button>`).join('')}</div>
    <p class="mono">${C.unomiVerify}</p>`,
  facts: () => `<h2>Recruiter quick sheet</h2>${dl(C.facts)}<p class="links">${a(C.gh, 'GitHub')}<button data-print>Print resume</button><button data-txt>Download plain text</button></p>`,
  skills: () => `<h2>Skills</h2>${skills()}`,
  courses: () => `<h2>Selected ASU coursework</h2><p class="lead">${C.edu.school}</p><ul>${li(C.courses)}</ul><h3>Coursework that supports this work</h3><p>${C.support}</p>`,
  verify: () => `<h2>Verify it yourself</h2>${verify()}`,
  how: () => `<h2>How I work</h2><ul>${li(C.how)}</ul>`,
  resume: (opts = {}) => {
    const cHtml = contactParts(opts)
      .map(p => p.href ? `<a href="${p.href}" target="_blank" rel="noopener">${p.txt}</a>` : `<span>${p.txt}</span>`)
      .join(' &nbsp;|&nbsp; ');
    const allJobs = [C.job, ...(C.extraJobs || [])];
    return `<article class="sheet">
      <header class="rhead"><h1>${C.name}</h1><p class="rcontact">${cHtml}</p></header>
      <h2>Education</h2>
      <div class="rrow"><b>${C.edu.school}</b><span>${C.edu.loc || C.loc}</span></div>
      <div class="rrow"><i>${C.edu.degree}</i><span>${C.edu.dates || C.edu.note}</span></div>
      <p class="rcourse"><b>Relevant Coursework:</b> ${C.courses.join(', ')}</p>
      <h2>Experience</h2>
      ${allJobs.map(j => `
        <div class="rrow"><b>${j.org}</b><span>${j.loc || ''}</span></div>
        <div class="rrow"><i>${j.role}</i><span>${j.dates}</span></div>
        <ul>${li(j.bullets)}</ul>
      `).join('')}
      <h2>Technical Projects</h2>
      ${C.projects.map(p => `
        <div class="rrow">
          <span><b>${p.name}</b> | <i class="rstack">${p.stack.join(', ')}</i></span>
          <span class="rlinks"><a href="${p.repo}" target="_blank" rel="noopener">GitHub</a> &middot; <a href="${p.demo}" target="_blank" rel="noopener">Live Demo</a>${p.dates ? ` &nbsp;|&nbsp; ${p.dates}` : ''}</span>
        </div>
        <ul>${li(p.bullets.slice(0, 2))}</ul>
      `).join('')}
      <h2>Technical Skills</h2>
      ${Object.entries(C.skills).map(([k, v]) => `<p class="rskill"><b>${k}:</b> ${v.join(', ')}</p>`).join('')}
    </article>`;
  },
  page: () => `<div class="col"><button data-close>Back to the walk</button><header><h1>${C.name}</h1><p class="lead">${C.title}, ${C.loc}</p><p>${C.summary}</p><p class="links">${a(C.gh, 'GitHub')}${clean(C.linkedin) ? a(C.linkedin, 'LinkedIn') : ''}<button data-print>Print resume</button><button data-txt>Download plain text</button></p></header>
    <section><h2>Recruiter quick sheet</h2>${dl(C.facts)}</section>
    <section><h2>Experience</h2>${H.job()}</section>
    <section><h2>Education</h2><p>${C.edu.degree}, ${C.edu.school} (${C.edu.dates || C.edu.note}).</p></section>
    <section><h2>Timeline</h2>${dl(C.timeline)}</section>
    <section><h2>Projects</h2>${C.projects.map(p => H.project(p).replace('<h2>', '<h3 class="pn">').replace('</h2>', '</h3>')).join('')}</section>
    <section><h2>Skills</h2>${skills()}<h3>ASU Coursework</h3><ul>${li(C.courses)}</ul><p>${C.support}</p></section>
    <section><h2>How I work</h2><ul>${li(C.how)}</ul></section>
    <section><h2>Verify it yourself</h2>${verify()}</section>
    ${C.refs.length ? `<section><h2>References</h2>${dl(C.refs.map(r => [r.who, r.what]))}</section>` : ''}</div>`,
  text: (opts = {}) => {
    const headerLine = contactParts(opts).map(p => p.txt).join(' | ');
    const allJobs = [C.job, ...(C.extraJobs || [])];
    return [
      C.name.toUpperCase(),
      headerLine,
      '',
      'EDUCATION',
      `${C.edu.school} (${C.edu.loc || C.loc}) — ${C.edu.degree} | ${C.edu.dates || C.edu.note}`,
      'Relevant Coursework: ' + C.courses.join(', '),
      '',
      'EXPERIENCE',
      ...allJobs.flatMap(j => [
        `${j.role} — ${j.org}${j.loc ? ' (' + j.loc + ')' : ''} | ${j.dates}`,
        ...j.bullets.map(b => '- ' + b),
        ''
      ]),
      'TECHNICAL PROJECTS',
      ...C.projects.flatMap(p => [
        `${p.name} | ${p.stack.join(', ')}${p.dates ? ' | ' + p.dates : ''}`,
        `Repo: ${p.repo} | Demo: ${p.demo}`,
        ...p.bullets.map(b => '- ' + b),
        ''
      ]),
      'TECHNICAL SKILLS',
      ...Object.entries(C.skills).map(([k, v]) => `${k}: ${v.join(', ')}`)
    ].join('\n');
  }
};

export class UI {
  constructor() {
    this.e = {
      load: $('#load'), bar: $('#bar i'), lt: $('#lt'),
      start: $('#start'), panel: $('#panel'), pbody: $('#pbody'),
      menu: $('#menu'), page: $('#page'), play: $('#play'), media: $('#media'),
      resume: $('#resume'), prompt: $('#prompt'), toastEl: $('#toast'), online: $('#online')
    };
    this.rOpts = {
      phone: C.phone || '',
      loc: C.resumeLoc || C.loc || '',
      auth: clean(C.workAuth)
    };
    this.renderResumeModal();
    this.e.page.innerHTML = H.page();
    this.onClose = () => {};
    document.addEventListener('click', ev => {
      if (ev.target.closest('[data-close]')) this.closeAll(true);
      if (ev.target.closest('[data-print]')) {
        if (this.e.resume.classList.contains('show')) print();
        else this.resumeView();
      }
      if (ev.target.closest('[data-print-now]')) print();
      if (ev.target.closest('[data-txt]')) this.downloadText();
      const pb = ev.target.closest('[data-play]');
      if (pb) { const proj = C.projects.find(x => x.id === pb.dataset.play); if (proj) this.play(proj); }
      const mb = ev.target.closest('[data-media]');
      if (mb) { const item = C.unomiMedia.find(x => x.id === mb.dataset.media); if (item) this.media(item); }
    });
    addEventListener('keydown', ev => { if (ev.key === 'Escape' && this.open && this.e.start.hidden) this.closeAll(true); });
  }

  downloadText() {
    const l = document.createElement('a');
    l.href = URL.createObjectURL(new Blob([H.text(this.rOpts)], { type: 'text/plain' }));
    l.download = 'foster-bright-resume.txt';
    l.click();
    setTimeout(() => URL.revokeObjectURL(l.href), 1000);
  }

  renderResumeModal() {
    this.e.resume.innerHTML = `
      <div class="rbar">
        <div class="rfields">
          <label>Phone <input id="rphone" type="text" placeholder="(555) 123-4567" value="${this.rOpts.phone.replace(/"/g, '&quot;')}"></label>
          <label>Location <input id="rloc" type="text" placeholder="South Pasadena, CA (Open to Relocation)" value="${this.rOpts.loc.replace(/"/g, '&quot;')}"></label>
          <label>Work Auth <input id="rauth" type="text" placeholder="Optional (e.g. Authorized to work in the U.S.)" value="${this.rOpts.auth.replace(/"/g, '&quot;')}"></label>
        </div>
        <div class="ractions">
          <button class="go" data-print-now>Print / Save as PDF</button>
          <button data-txt>Download .txt</button>
          <button data-close>Close</button>
        </div>
      </div>
      <div id="rsheet">${H.resume(this.rOpts)}</div>`;
    const sync = () => {
      this.rOpts.phone = $('#rphone').value;
      this.rOpts.loc = $('#rloc').value;
      this.rOpts.auth = $('#rauth').value;
      $('#rsheet').innerHTML = H.resume(this.rOpts);
    };
    $('#rphone').oninput = sync;
    $('#rloc').oninput = sync;
    $('#rauth').oninput = sync;
  }

  get open() { return !this.e.start.hidden || !this.e.panel.hidden || !this.e.menu.hidden || !this.e.page.hidden || !this.e.play.hidden || !this.e.media.hidden || this.e.resume.classList.contains('show'); }
  progress(f, m) { this.e.bar.style.width = Math.round(f * 100) + '%'; if (m) this.e.lt.textContent = m; }
  ready() { this.e.load.hidden = true; this.e.start.hidden = false; $('#enter').focus(); }
  lockOff() { document.exitPointerLock && document.exitPointerLock(); }
  setOnline(n) { if (!this.e.online) return; this.e.online.hidden = n < 1; this.e.online.textContent = n === 1 ? '1 visitor online' : `${n} visitors online`; }
  panel(html) { this.closeAll(); this.e.pbody.innerHTML = html; this.e.panel.hidden = false; this.e.panel.scrollTop = 0; this.lockOff(); $('#panel [data-close]').focus(); }
  menu(on = true) { this.closeAll(); this.e.menu.hidden = !on; if (on) { this.lockOff(); $('#resumebtn').focus(); } }
  page(on = true) { this.closeAll(); this.e.page.hidden = !on; this.e.page.scrollTop = 0; if (on) { this.lockOff(); const btn = $('#page [data-close]'); if (btn) btn.focus(); } }
  resumeView() { this.closeAll(); this.e.resume.classList.add('show'); this.e.resume.scrollTop = 0; this.lockOff(); }
  
  
  // Full-screen UNOMi video player (unmuted with playback controls so recruiters can hear speaking dialogue!)
  media(item) {
    this.closeAll();
    this.e.media.hidden = false;
    this.lockOff();
    $('#mtitle').textContent = item.title;
    $('#msub').textContent = item.subtitle;
    $('#mcap').textContent = item.caption;
    const stage = $('#mstage');
    stage.replaceChildren();
    const fallback = () => {
      const box = document.createElement('div');
      box.className = 'mempty';
      box.innerHTML = `<h3>${item.slot || 'Video slot'} ready</h3><p class="lead">Drop your .mp4 video into your repo at:</p><p class="mono">${item.src}</p><p>Once pushed to GitHub Pages, this 3D wall screen will auto-play muted in-world and play with full audio when visitors press E.</p>`;
      stage.replaceChildren(box);
    };
    const v = document.createElement('video');
    v.src = item.src; v.controls = true; v.autoplay = true; v.loop = true; v.playsInline = true;
    v.onerror = fallback;
    stage.append(v);
    $('#mexit').focus();
  }

  killMedia() {
    const v = $('#mstage video');
    if (v) { v.onerror = null; v.pause(); v.removeAttribute('src'); v.load(); }
    $('#mstage').replaceChildren();
    this.e.media.hidden = true;
  }

  play(p) {
    this.closeAll(); this.e.play.hidden = false; this.lockOff(); $('#ptitle').textContent = p.name; $('#pnew').href = p.demo;
    $('#pnote').textContent = p.cold
      ? COLD + ' Multiplayer: open it in two tabs or with a friend for Quick Match, or use the bot button to play solo.'
      : 'Loading the live site. If framing is blocked or slow, use Open in new tab.';
    const fr = document.createElement('iframe');
    fr.title = p.name;
    fr.allow = 'autoplay; fullscreen; clipboard-write';
    fr.src = p.demo;
    $('#pframe').replaceChildren(fr);
    const t0 = Date.now();
    clearInterval(this.pt);
    $('#pel').textContent = '0s';
    this.pt = setInterval(() => { $('#pel').textContent = Math.floor((Date.now() - t0) / 1000) + 's'; }, 1000);
    fr.onload = () => { clearInterval(this.pt); $('#pel').textContent = 'loaded'; };
    $('#pexit').focus();
  }

  killPlay() { clearInterval(this.pt); $('#pframe').replaceChildren(); this.e.play.hidden = true; }
  closeAll(notify) { for (const k of ['start', 'panel', 'menu', 'page']) this.e[k].hidden = true; this.killPlay(); this.killMedia(); this.e.resume.classList.remove('show'); if (notify) this.onClose(); }
  prompt(t) { t = t || ''; if (t === this.lastPrompt) return; this.lastPrompt = t; this.e.prompt.hidden = !t; if (t) this.e.prompt.innerHTML = '<b>E</b> ' + t; } // DOM is only touched when the text changes
  toast(m) { const t = this.e.toastEl; t.textContent = m; t.classList.add('show'); clearTimeout(this.tt); this.tt = setTimeout(() => t.classList.remove('show'), 2800); }
}
