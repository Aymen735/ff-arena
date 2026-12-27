'use strict';
const root = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const $ = id => document.getElementById(id);
const val = id => ($(id)?.value || '').trim();
const fmt = t => t ? new Date(t).toLocaleString('ar-MA', {dateStyle:'medium', timeStyle:'short'}) : '';

firebase.initializeApp(window.FIREBASE_CONFIG);
const auth = firebase.auth(), db = firebase.firestore();
const FV = firebase.firestore.FieldValue;

let S = {};           // الحالة
let unsubs = [];
function reset() {
  unsubs.forEach(u => u()); unsubs = [];
  S = {me:null, admin:false, tab:'home', sub:'prize', tours:[], anns:[], reports:[], users:[], codes:[], squad:null, msgs:[], joined:{}, chat:null, since:Date.now()};
}
reset();

function toast(text) {
  const d = document.createElement('div'); d.textContent = text;
  $('toast').appendChild(d); setTimeout(() => d.remove(), 5000);
}
async function notify(title, body) {
  toast(title + (body ? ' — ' + body : ''));
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    reg ? reg.showNotification(title, {body, icon:'icon.svg', dir:'rtl'}) : new Notification(title, {body});
  } catch (e) {}
}
const ERR = {
  'auth/invalid-credential':'البريد أو كلمة السر غير صحيحة', 'auth/wrong-password':'كلمة السر غير صحيحة',
  'auth/user-not-found':'الحساب غير موجود', 'auth/email-already-in-use':'هذا البريد مسجل من قبل',
  'auth/weak-password':'كلمة السر قصيرة (6 أحرف على الأقل)', 'auth/invalid-email':'بريد غير صالح',
  'auth/too-many-requests':'محاولات كثيرة، انتظر قليلاً', 'permission-denied':'العملية غير مسموحة'
};
const fail = e => { console.error(e); toast(ERR[e.code] || e.message); };

/* ───────── الدخول ───────── */
function authView(mode = 'login') {
  root.innerHTML = `<div class="logo">FF <b>ARENA</b></div><p class="mut" style="text-align:center;margin-bottom:18px">بطولات فري فاير</p>
  <div class="tabs"><button data-go="login" class="${mode==='login'?'on':''}">دخول</button><button data-go="signup" class="${mode==='signup'?'on':''}">تسجيل جديد</button></div>
  <form class="card" id="f">
    ${mode === 'signup' ? `
      <input id="email" type="email" placeholder="البريد الإلكتروني" required>
      <input id="name" placeholder="الاسم" maxlength="30" required>
      <input id="pid" inputmode="numeric" pattern="[0-9]{5,15}" placeholder="معرف اللاعب (ID)" required>
      <input id="pass" type="password" placeholder="كلمة السر" minlength="6" required>
      <button class="main">إنشاء الحساب</button>` : `
      <input id="email" placeholder="البريد الإلكتروني أو الاسم" required>
      <input id="pass" type="password" placeholder="كلمة السر" required>
      <button class="main">دخول</button>
      <p class="mut" style="margin-top:10px;text-align:center"><a data-forgot style="cursor:pointer">نسيت كلمة السر؟</a></p>`}
  </form>`;
  root.querySelectorAll('[data-go]').forEach(b => b.onclick = () => authView(b.dataset.go));
  const fg = root.querySelector('[data-forgot]');
  if (fg) fg.onclick = () => val('email').includes('@')
    ? auth.sendPasswordResetEmail(val('email')).then(() => toast('أرسلنا رابط التغيير إلى بريدك')).catch(fail)
    : toast('اكتب بريدك أولاً');
  $('f').onsubmit = async ev => {
    ev.preventDefault();
    const btn = ev.target.querySelector('.main'); btn.disabled = true;
    try {
      if (mode === 'login') {
        let email = val('email');
        if (email.toLowerCase() === window.DEV_NAME.toLowerCase()) email = window.DEV_EMAIL;
        await auth.signInWithEmailAndPassword(email, $('pass').value);
      } else {
        const name = val('name'), playerId = val('pid');
        if (name.toLowerCase() === window.DEV_NAME.toLowerCase()) throw new Error('هذا الاسم محجوز');
        S.signup = {name, playerId};
        await auth.createUserWithEmailAndPassword(val('email'), $('pass').value);
      }
    } catch (e) { btn.disabled = false; fail(e); }
  };
}

/* ───────── بدء الجلسة ───────── */
auth.onAuthStateChanged(async user => {
  const signup = S.signup; reset();
  if (!user) return authView();
  try {
    S.uid = user.uid;
    S.admin = (await db.doc('admins/' + user.uid).get()).exists;
    if (!S.admin) {
      const ref = db.doc('users/' + user.uid);
      if (!(await ref.get()).exists) await ref.set({
        name: signup?.name || user.email.split('@')[0].slice(0,30), playerId: signup?.playerId || '',
        email: user.email, balance: 0, squadId: '', lastCode: '', lastJoin: '', createdAt: Date.now()
      });
    }
    listen();
  } catch (e) { fail(e); }
});

const list = snap => snap.docs.map(d => ({id: d.id, ...d.data()}));
const watch = (query, cb) => unsubs.push(query.onSnapshot(cb, fail));

function listen() {
  watch(db.collection('tournaments').orderBy('createdAt','desc').limit(60), s => {
    S.tours = list(s); render(); checkJoined();
  });
  if (S.admin) {
    S.tab = 'codes';
    watch(db.collection('users'), s => { S.users = list(s); render(); });
    watch(db.collection('codes').orderBy('createdAt','desc').limit(100), s => { S.codes = list(s); render(); });
    watch(db.collection('reports').orderBy('createdAt','desc').limit(100), s => {
      s.docChanges().forEach(c => {
        const r = c.doc.data();
        if (c.type === 'added' && r.important && r.createdAt > S.since) notify('⚠️ بلاغ مهم من ' + r.name, r.text);
      });
      S.reports = list(s); render();
    });
  } else {
    watch(db.doc('users/' + S.uid), s => {
      if (!s.exists) return;
      const old = S.me?.squadId; S.me = s.data();
      if (old !== S.me.squadId) watchSquad();
      render(); checkJoined();
    });
    const seenKey = 'seen-' + S.uid;
    let seen = 0; try { seen = +localStorage.getItem(seenKey) || 0; } catch (e) {}
    watch(db.collection('announcements').orderBy('createdAt','desc').limit(20), s => {
      S.anns = list(s);
      const fresh = S.anns.filter(a => a.createdAt > seen);
      if (fresh.length) {
        notify(fresh[0].title, fresh[0].body);
        seen = fresh[0].createdAt; try { localStorage.setItem(seenKey, seen); } catch (e) {}
      }
      render();
    });
    watch(db.collection(`users/${S.uid}/messages`).orderBy('createdAt'), s => {
      s.docChanges().forEach(c => {
        const m = c.doc.data();
        if (c.type === 'added' && m.from === 'dev' && m.createdAt > S.since) notify('رسالة من المطور', m.text);
      });
      S.msgs = list(s); render();
    });
  }
}
let squadUnsub;
function watchSquad() {
  squadUnsub?.(); S.squad = null;
  if (!S.me.squadId) return;
  squadUnsub = db.doc('squads/' + S.me.squadId).onSnapshot(s => {
    S.squad = s.exists && s.data().members.includes(S.uid) ? {id: s.id, ...s.data()} : null;
    if (!S.squad) db.doc('users/' + S.uid).update({squadId: ''}).catch(() => {});
    render();
  }, fail);
  unsubs.push(squadUnsub);
}
const entryId = t => t.mode === 'solo' ? S.uid : (S.me?.squadId || '');
async function checkJoined() {
  if (S.admin || !S.me) return;
  await Promise.all(S.tours.map(async t => {
    const pid = entryId(t);
    if (!pid) { delete S.joined[t.id]; return; }
    const p = await db.doc(`tournaments/${t.id}/participants/${pid}`).get();
    if (!p.exists || (t.mode === 'squad' && !p.data().members.includes(S.uid))) { delete S.joined[t.id]; return; }
    const room = await db.doc(`tournaments/${t.id}/private/room`).get().catch(() => null);
    S.joined[t.id] = {room: room?.exists ? room.data().text : ''};
  })).catch(fail);
  render();
}

/* ───────── العرض ───────── */
const ACT = {};
function render() {
  if (!S.admin && !S.me) return;
  // نحفظ ما يكتبه المستخدم قبل إعادة الرسم
  const keep = {}, focus = document.activeElement?.id;
  root.querySelectorAll('input,textarea,select').forEach(e => { if (e.id) keep[e.id] = e.value; });
  const tabs = S.admin
    ? [['codes','🎟️','الأكواد'], ['tours','🏆','البطولات'], ['players','👥','اللاعبون']]
    : [['account','👤','حسابي'], ['home','🏠','الرئيسية'], ['reports','📣','البلاغات']];
  const views = {codes: codesView, tours: adminTours, players: playersView, home: homeView, account: accountView, reports: reportsView};
  const dot = S.admin && S.reports.some(r => r.important && r.status === 'open');
  root.innerHTML = `<header><h1>${S.admin ? '🛠️ بوابة المطورين' : 'أهلاً ' + esc(S.me.name)}</h1>
    ${S.admin ? '<button class="sm" data-a="logout">خروج</button>' : `<span class="coin">💰 ${+S.me.balance}</span>`}</header>
    ${views[S.tab]()}
    <nav>${tabs.map(([k,i,l]) => `<button data-a="tab" data-v="${k}" class="${S.tab===k?'on':''}"><i>${i}</i>${l}${k==='players'&&dot?'<span class="dot"></span>':''}</button>`).join('')}</nav>`;
  for (const id in keep) if ($(id)) $(id).value = keep[id];
  if (focus) $(focus)?.focus();
}
root.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-a]'); if (!b || b.disabled) return;
  b.disabled = true;
  try { await ACT[b.dataset.a](b.dataset.v, b.dataset.w); } catch (e) { fail(e); }
  b.disabled = false;
});
ACT.tab = v => { S.tab = v; S.chat = null; render(); scrollTo(0,0); };
ACT.sub = v => { S.sub = v; render(); };
ACT.logout = () => { squadUnsub = null; return auth.signOut(); };
ACT.perm = async () => {
  if (!('Notification' in window)) return toast('متصفحك لا يدعم الإشعارات');
  toast(await Notification.requestPermission() === 'granted' ? 'تم تفعيل الإشعارات' : 'لم يتم السماح بالإشعارات');
};

function tourCard(t, buttons) {
  const pct = Math.min(100, t.count / t.max * 100);
  return `<div class="card ${t.prize ? 'prize' : ''}">
    <div class="row"><b>${esc(t.title)}</b><span class="tag">${t.mode === 'solo' ? 'سولو' : 'سكواد'}</span></div>
    <div class="mut">🗓️ ${fmt(t.startAt)}</div>
    <div class="row"><span>${t.prize ? '🎁 ' + esc(t.prize) : '🎮 بدون مكافأة'}</span><span class="mut">${t.fee ? 'الرسوم: ' + t.fee + ' نقطة' : 'مجانية'}</span></div>
    <div class="bar"><span style="width:${pct}%"></span></div>
    <div class="mut">${t.count} / ${t.max} ${t.mode === 'solo' ? 'لاعب' : 'سكواد'} ${t.count >= t.max ? '• اكتمل العدد ✅' : ''}</div>
    ${t.status === 'done' ? `<p>👑 الفائز: <b>${esc(t.winnerName)}</b></p>` : t.status === 'cancelled' ? '<p class="mut">أُلغيت وأُعيدت الرسوم</p>' : ''}
    ${buttons}</div>`;
}

/* ───── واجهة اللاعب ───── */
function homeView() {
  const items = S.tours.filter(t => S.sub === 'prize' ? t.prize : t.mode === S.sub);
  return `<div class="tabs">${[['prize','🎁 المكافآت'],['solo','سولو'],['squad','سكواد']].map(([k,l]) => `<button data-a="sub" data-v="${k}" class="${S.sub===k?'on':''}">${l}</button>`).join('')}</div>
  ${S.anns[0] ? `<div class="card"><b>📢 ${esc(S.anns[0].title)}</b><div class="mut">${esc(S.anns[0].body)}</div></div>` : ''}
  ${items.map(t => {
    const j = S.joined[t.id];
    let btn = '';
    if (j) btn = `<p style="color:var(--ok)">✔️ أنت مشارك</p>${j.room ? `<p>🔑 الغرفة: <code>${esc(j.room)}</code></p>` : '<p class="mut">ستظهر معلومات الغرفة هنا</p>'}`;
    else if (t.status === 'open' && t.count < t.max) btn = `<button class="main" data-a="join" data-v="${t.id}">انضمام${t.fee ? ' (' + t.fee + ' نقطة)' : ''}</button>`;
    return tourCard(t, btn);
  }).join('') || '<p class="mut">لا توجد بطولات هنا حالياً</p>'}`;
}
ACT.join = async id => {
  const t = S.tours.find(x => x.id === id), me = S.me;
  if (!me.playerId) { S.tab = 'account'; render(); return toast('أضف معرف اللاعب أولاً'); }
  if (t.mode === 'squad') {
    if (!S.squad) { S.tab = 'account'; render(); return toast('أنشئ سكواد أو انضم إلى واحد'); }
    if (S.squad.ownerId !== S.uid) return toast('قائد السكواد فقط يسجل الفريق');
    if (S.squad.members.length !== 4) return toast('يجب أن يكون السكواد 4 لاعبين');
  }
  if (me.balance < t.fee) { S.tab = 'account'; render(); return toast('رصيدك غير كافٍ، اشحن أولاً'); }
  if (t.fee && !confirm(`سيتم خصم ${t.fee} نقطة. متابعة؟`)) return;
  const pid = entryId(t), tref = db.doc('tournaments/' + id), uref = db.doc('users/' + S.uid);
  await db.runTransaction(async tx => {
    const td = (await tx.get(tref)).data(), ud = (await tx.get(uref)).data();
    const pref = tref.collection('participants').doc(pid);
    if ((await tx.get(pref)).exists) throw new Error('مسجل من قبل');
    if (td.status !== 'open' || td.count >= td.max) throw new Error('البطولة مغلقة أو مكتملة');
    if (ud.balance < td.fee) throw new Error('رصيدك غير كافٍ');
    const squad = t.mode === 'squad';
    tx.set(pref, {
      ownerId: S.uid, name: squad ? S.squad.name : ud.name, playerId: ud.playerId,
      members: squad ? S.squad.members : [S.uid],
      roster: squad ? S.squad.members.map(m => S.squad.info[m].name + ' (' + S.squad.info[m].playerId + ')').join('، ') : '',
      paid: td.fee, joinedAt: Date.now()
    });
    tx.update(tref, {count: td.count + 1});
    tx.update(uref, {balance: ud.balance - td.fee, lastJoin: id});
  });
  toast('تم تسجيلك ✅'); await checkJoined();
};

function accountView() {
  const me = S.me, q = S.squad;
  return `<div class="card"><h2 style="margin-top:0">💳 شحن الرصيد</h2>
    <p>رصيدك: <b style="color:var(--b)">${+me.balance} نقطة</b></p>
    <input id="code" placeholder="FF-XXXX-XXXX-XXXX" dir="ltr" autocapitalize="characters">
    <button class="main" data-a="redeem">شحن</button></div>
  <div class="card"><h2 style="margin-top:0">🛡️ السكواد</h2>
    ${q ? `<b>${esc(q.name)}</b><p class="mut">رمز الدعوة: <code>${esc(q.id)}</code></p>
      ${q.members.map(m => `<div>${m === q.ownerId ? '👑' : '•'} ${esc(q.info[m]?.name)} <span class="mut">${esc(q.info[m]?.playerId)}</span></div>`).join('')}
      <p class="mut">${q.members.length} / 4</p>
      <button class="sm bad" data-a="leave">${q.ownerId === S.uid ? 'حذف السكواد' : 'مغادرة'}</button>`
    : `<input id="sqname" placeholder="اسم السكواد الجديد" maxlength="30"><button class="main" data-a="createSquad">إنشاء سكواد</button>
       <h2>أو انضم برمز دعوة</h2><input id="sqcode" placeholder="رمز الدعوة" dir="ltr"><button data-a="joinSquad">انضمام</button>`}</div>
  <div class="card"><h2 style="margin-top:0">👤 بياناتي</h2><p class="mut">${esc(me.email)}</p>
    <input id="pname" value="${esc(me.name)}" maxlength="30"><input id="ppid" value="${esc(me.playerId)}" inputmode="numeric" placeholder="معرف اللاعب">
    <button data-a="saveProfile">حفظ</button>
    <h2>تغيير كلمة السر</h2><input id="oldp" type="password" placeholder="الحالية"><input id="newp" type="password" placeholder="الجديدة (6 أحرف على الأقل)">
    <button data-a="changePass">تغيير</button></div>
  <button class="main" data-a="perm">🔔 تفعيل الإشعارات</button><p style="height:8px"></p>
  <button class="bad" data-a="logout" style="width:100%">تسجيل الخروج</button>`;
}
ACT.redeem = async () => {
  const code = val('code').toUpperCase().replace(/\s/g, '');
  if (!/^FF(-[A-Z0-9]{4}){3}$/.test(code)) return toast('صيغة الرمز غير صحيحة');
  const cref = db.doc('codes/' + code), uref = db.doc('users/' + S.uid);
  let pts;
  await db.runTransaction(async tx => {
    const c = await tx.get(cref), u = await tx.get(uref);
    if (!c.exists) throw new Error('الرمز غير موجود');
    if (c.data().used) throw new Error('هذا الرمز مستعمل من قبل');
    pts = c.data().points;
    tx.update(cref, {used: true, usedBy: S.uid, usedAt: Date.now()});
    tx.update(uref, {balance: u.data().balance + pts, lastCode: code});
  });
  $('code').value = ''; toast(`تمت إضافة ${pts} نقطة 🎉`);
};
ACT.saveProfile = async () => {
  const name = val('pname'), playerId = val('ppid');
  if (!name || name.toLowerCase() === window.DEV_NAME.toLowerCase()) return toast('اسم غير مسموح');
  if (!/^[0-9]{5,15}$/.test(playerId)) return toast('معرف اللاعب أرقام فقط');
  await db.doc('users/' + S.uid).update({name, playerId});
  toast('تم الحفظ');
};
ACT.changePass = async () => {
  const u = auth.currentUser;
  await u.reauthenticateWithCredential(firebase.auth.EmailAuthProvider.credential(u.email, $('oldp').value));
  await u.updatePassword($('newp').value);
  $('oldp').value = $('newp').value = ''; toast('تم تغيير كلمة السر');
};
const rand = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), x => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[x % 32]).join('');
const myInfo = () => ({name: S.me.name, playerId: S.me.playerId});
ACT.createSquad = async () => {
  const name = val('sqname');
  if (!name || !S.me.playerId) return toast('اكتب اسم السكواد وتأكد من معرف اللاعب');
  const id = rand(8), b = db.batch();
  b.set(db.doc('squads/' + id), {name, ownerId: S.uid, members: [S.uid], info: {[S.uid]: myInfo()}});
  b.update(db.doc('users/' + S.uid), {squadId: id});
  await b.commit();
};
ACT.joinSquad = async () => {
  const id = val('sqcode').toUpperCase();
  if (!/^[A-Z0-9]{8}$/.test(id) || !S.me.playerId) return toast('رمز غير صالح أو معرف اللاعب ناقص');
  const ref = db.doc('squads/' + id);
  await db.runTransaction(async tx => {
    const s = await tx.get(ref);
    if (!s.exists) throw new Error('السكواد غير موجود');
    if (s.data().members.length >= 4) throw new Error('السكواد مكتمل');
    tx.update(ref, {members: [...s.data().members, S.uid], ['info.' + S.uid]: myInfo()});
    tx.update(db.doc('users/' + S.uid), {squadId: id});
  });
};
ACT.leave = async () => {
  if (!confirm('متأكد؟')) return;
  const q = S.squad, ref = db.doc('squads/' + q.id), b = db.batch();
  if (q.ownerId === S.uid) b.delete(ref);
  else b.update(ref, {members: q.members.filter(m => m !== S.uid), ['info.' + S.uid]: FV.delete()});
  b.update(db.doc('users/' + S.uid), {squadId: ''});
  await b.commit();
};

const KINDS = {cheat:'غش أو هكر', pay:'مشكل في الشحن أو الرصيد', abuse:'مستخدم مسيء', bug:'مشكل في التطبيق', other:'اقتراح / آخر'};
const chatHtml = (msgs, mine) => msgs.map(m => `<div class="msg ${m.from === mine ? 'me' : ''}">${esc(m.text)}<div class="mut">${fmt(m.createdAt)}</div></div>`).join('');
function reportsView() {
  return `<div class="card"><h2 style="margin-top:0">📣 إرسال بلاغ</h2>
    <select id="kind">${Object.entries(KINDS).map(([k,v]) => `<option value="${k}">${v}</option>`).join('')}</select>
    <input id="target" placeholder="معرف اللاعب المُبلَّغ عنه (اختياري)" maxlength="15">
    <textarea id="rtext" rows="4" maxlength="1000" placeholder="اشرح المشكل"></textarea>
    <button class="main" data-a="report">إرسال</button></div>
  <h2>💬 المحادثة مع المطور</h2>${chatHtml(S.msgs, 'user') || '<p class="mut">لا رسائل بعد</p>'}
  <textarea id="mtext" rows="2" maxlength="1000" placeholder="اكتب رسالة"></textarea><button data-a="send">إرسال الرسالة</button>`;
}
ACT.report = async () => {
  const text = val('rtext'), kind = val('kind');
  if (text.length < 5) return toast('اشرح المشكل أكثر');
  await db.collection('reports').add({uid: S.uid, name: S.me.name, playerId: S.me.playerId, kind, target: val('target'), text,
    important: ['cheat','pay','abuse'].includes(kind), status: 'open', createdAt: Date.now()});
  $('rtext').value = $('target').value = ''; toast('وصل بلاغك للمطور');
};
ACT.send = async () => {
  const text = val('mtext'); if (!text) return;
  $('mtext').value = '';
  await db.collection(`users/${S.admin ? S.chat : S.uid}/messages`).add({from: S.admin ? 'dev' : 'user', text, createdAt: Date.now()});
};

/* ───── واجهة المطور ───── */
function codesView() {
  return `<div class="card"><h2 style="margin-top:0">إنشاء رموز</h2>
    <input id="pts" type="number" min="1" placeholder="عدد النقاط لكل رمز (مثلاً 100)">
    <input id="qty" type="number" min="1" max="50" placeholder="عدد الرموز (1 إلى 50)">
    <button class="main" data-a="makeCodes">إنشاء</button></div>
  ${S.codes.map(c => `<div class="card"><div class="row"><code>${esc(c.id)}</code><b style="color:var(--b)">${+c.points}</b></div>
    <div class="row"><span class="mut">${c.used ? '🔴 استعمله ' + esc(S.users.find(u => u.id === c.usedBy)?.name || '') : '🟢 صالح'}</span>
    ${c.used ? '' : `<span><button class="sm" data-a="copy" data-v="${esc(c.id)}">نسخ</button> <button class="sm bad" data-a="delCode" data-v="${esc(c.id)}">حذف</button></span>`}</div></div>`).join('')}`;
}
ACT.makeCodes = async () => {
  const points = +val('pts'), qty = +(val('qty') || 1);
  if (!Number.isInteger(points) || points < 1 || points > 100000 || !Number.isInteger(qty) || qty < 1 || qty > 50) return toast('تحقق من الأرقام');
  const b = db.batch();
  for (let i = 0; i < qty; i++) b.set(db.doc(`codes/FF-${rand(4)}-${rand(4)}-${rand(4)}`), {points, used: false, usedBy: '', createdAt: Date.now()});
  await b.commit(); toast(`تم إنشاء ${qty} رمز`);
};
ACT.copy = v => navigator.clipboard.writeText(v).then(() => toast('تم النسخ'));
ACT.delCode = async v => { if (confirm('حذف الرمز؟')) await db.doc('codes/' + v).delete(); };

function adminTours() {
  return `<div class="card"><h2 style="margin-top:0">إنشاء بطولة</h2>
    <input id="ttitle" placeholder="اسم البطولة" maxlength="60">
    <select id="tmode"><option value="solo">سولو</option><option value="squad">سكواد</option></select>
    <input id="tprize" placeholder="المكافأة (اتركها فارغة = بدون مكافأة)" maxlength="60">
    <input id="tfee" type="number" min="0" placeholder="رسوم التسجيل بالنقاط (للبطولات ذات المكافأة)">
    <input id="tmax" type="number" min="2" placeholder="العدد المطلوب (لاعبين أو سكوادات)">
    <label class="mut">موعد البطولة</label><input id="tdate" type="datetime-local">
    <button class="main" data-a="makeTour">نشر البطولة</button></div>
  ${S.tours.map(t => tourCard(t, `<div class="row" style="justify-content:flex-start">
      <button class="sm" data-a="parts" data-v="${t.id}">المشاركون</button>
      ${t.status === 'open' ? `<button class="sm" data-a="room" data-v="${t.id}">معلومات الغرفة</button><button class="sm bad" data-a="cancel" data-v="${t.id}">إلغاء</button>` : ''}</div>
      ${S.open === t.id ? (S.parts.map(p => `<div class="card"><b>${esc(p.name)}</b> <span class="mut">${esc(p.playerId)}</span><div class="mut">${esc(p.roster)}</div>
        <button class="sm" data-a="chat" data-v="${esc(p.ownerId)}">مراسلة</button>
        ${t.status === 'open' ? `<button class="sm" data-a="winner" data-v="${t.id}" data-w="${esc(p.id)}">👑 فائز</button>` : ''}</div>`).join('') || '<p class="mut">لا أحد بعد</p>') : ''}`)).join('')}`;
}
const announce = (title, body) => db.collection('announcements').add({title, body, createdAt: Date.now()});
ACT.makeTour = async () => {
  const title = val('ttitle'), mode = val('tmode'), prize = val('tprize'), fee = prize ? +(val('tfee') || 0) : 0, max = +val('tmax'), startAt = Date.parse(val('tdate'));
  if (!title || !Number.isInteger(max) || max < 2 || !Number.isInteger(fee) || fee < 0 || !startAt) return toast('أكمل كل الخانات');
  await db.collection('tournaments').add({title, mode, prize, fee, max, count: 0, startAt, status: 'open', winnerName: '', createdAt: Date.now()});
  await announce('بطولة جديدة: ' + title, 'الموعد: ' + fmt(startAt));
  ['ttitle','tprize','tfee','tmax','tdate'].forEach(i => $(i).value = '');
  toast('تم النشر');
};
const getParts = async id => list(await db.collection(`tournaments/${id}/participants`).get());
ACT.parts = async id => { S.open = S.open === id ? null : id; S.parts = S.open ? await getParts(id) : []; render(); };
ACT.room = async id => {
  const text = prompt('رقم الغرفة وكلمة سرها (يراها المشاركون فقط):'); if (!text) return;
  await db.doc(`tournaments/${id}/private/room`).set({text});
  await announce('معلومات الغرفة جاهزة', S.tours.find(t => t.id === id).title); toast('تم');
};
ACT.winner = async (id, pid) => {
  const t = S.tours.find(x => x.id === id), p = S.parts.find(x => x.id === pid);
  if (!confirm('إعلان ' + p.name + ' فائزاً؟')) return;
  await db.doc('tournaments/' + id).update({status: 'done', winnerName: p.name});
  await announce('👑 الفائز في ' + t.title, p.name);
  await db.collection(`users/${p.ownerId}/messages`).add({from: 'dev', text: `مبروك! فزت في "${t.title}"${t.prize ? ' — مكافأتك: ' + t.prize : ''}. رد هنا لاستلامها.`, createdAt: Date.now()});
};
ACT.cancel = async id => {
  if (!confirm('إلغاء البطولة وإرجاع الرسوم؟')) return;
  const tref = db.doc('tournaments/' + id);
  await tref.update({status: 'cancelled'});   // يمنع التسجيل أثناء الإرجاع
  for (const p of await getParts(id)) {
    if (p.refunded || !p.paid) continue;
    const b = db.batch();
    b.update(db.doc('users/' + p.ownerId), {balance: FV.increment(p.paid)});
    b.update(tref.collection('participants').doc(p.id), {refunded: true});
    await b.commit();
  }
  await announce('أُلغيت بطولة', S.tours.find(t => t.id === id).title);
};

let chatUnsub;
ACT.chat = uid => {
  if ($('mtext')) $('mtext').value = '';
  chatUnsub?.(); S.chat = uid; S.msgs = []; S.tab = 'players';
  chatUnsub = db.collection(`users/${uid}/messages`).orderBy('createdAt').onSnapshot(s => { S.msgs = list(s); render(); }, fail);
  unsubs.push(chatUnsub); render();
};
function playersView() {
  if (S.chat) {
    const u = S.users.find(x => x.id === S.chat) || {};
    return `<button class="sm" data-a="tab" data-v="players">رجوع</button>
      <div class="card"><b>${esc(u.name)}</b><div class="mut">ID: ${esc(u.playerId)} • ${esc(u.email)} • الرصيد: ${+u.balance || 0}</div></div>
      ${chatHtml(S.msgs, 'dev')}<textarea id="mtext" rows="2" maxlength="1000" placeholder="اكتب رسالة"></textarea><button class="main" data-a="send">إرسال</button>`;
  }
  const open = S.reports.filter(r => r.status === 'open').sort((a,b) => b.important - a.important);
  return `<button data-a="perm" style="width:100%">🔔 تفعيل إشعارات البلاغات المهمة</button>
  <h2>البلاغات (${open.length})</h2>${open.map(r => `<div class="card ${r.important ? 'prize' : ''}">
    <b>${r.important ? '⚠️ ' : ''}${esc(KINDS[r.kind])}</b><div class="mut">${esc(r.name)} • ${fmt(r.createdAt)}${r.target ? ' • ضد: ' + esc(r.target) : ''}</div>
    <p>${esc(r.text)}</p><button class="sm" data-a="chat" data-v="${esc(r.uid)}">رد</button> <button class="sm" data-a="closeReport" data-v="${r.id}">تم الحل</button></div>`).join('')}
  <h2>اللاعبون (${S.users.length})</h2><input id="search" placeholder="ابحث بالاسم أو المعرف ثم اضغط بحث"><button data-a="search">بحث</button><p style="height:8px"></p>
  ${S.users.filter(u => !S.q || (u.name + u.playerId).toLowerCase().includes(S.q)).map(u => `<div class="card row"><div><b>${esc(u.name)}</b><div class="mut">${esc(u.playerId)} • ${+u.balance} نقطة</div></div>
    <button class="sm" data-a="chat" data-v="${u.id}">مراسلة</button></div>`).join('')}`;
}
ACT.search = () => { S.q = val('search').toLowerCase(); render(); };
ACT.closeReport = id => db.doc('reports/' + id).update({status: 'closed'});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
