// 연결된 안드로이드 기기(가상 기기)에서 앱을 실행해 계산, 저장, 자료 받기, 화면을 확인한다.
// 사용: node smoke.mjs <시험용.apk> <배포용.apk> <화면을 저장할 폴더> [webview|notice]
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const [apk, release, shots, expected = 'webview'] = process.argv.slice(2);
const PKG = 'io.github.jayhk.rentcalculator';
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', maxBuffer: 1 << 26 }).trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (what, f, seconds = 60) => {
  for (let i = 0; i < seconds * 2; i++) { try { const v = await f(); if (v) return v; } catch { /* 아직 준비되지 않음 */ } await sleep(500); }
  throw new Error('시간 초과: ' + what);
};
let failed = 0;
const check = (name, ok, info = '') => { if (!ok) failed++; console.log(`${ok ? '통과' : '실패'}  ${name}${info === '' ? '' : ' → ' + info}`); };
const shot = name => writeFileSync(`${shots}/${name}.png`, execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 26 }));
const start = () => adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
const running = () => { try { return adb('shell', 'pidof', PKG) !== ''; } catch { return false; } };
const stop = () => adb('shell', 'am', 'force-stop', PKG);

/** 앱이 다시 시작되거나 화면이 다시 만들어진 이유를 찾기 위한 기기 기록 */
const history = () => adb('logcat', '-d', '-v', 'time').split('\n').filter(l => l.includes('rentcalculator') && /relaunch|config|died|kill|force|FATAL|crash|Displayed|START u0/i.test(l)).slice(-14).join('\n    ');

/** 앱 안의 WebView에 연결해 그 안에서 코드를 실행하는 함수를 돌려준다. 끊기면 기록을 남기고 다시 연결한다. */
const LOST = '앱 화면과 연결이 끊김';
const connect = async () => {
  let now, left = 3;
  const again = async work => {
    for (;;) {
      try { now ??= await open(); return await work(); } catch (e) {
        if (now && e.message !== LOST) throw e;
        const log = history(); now = null;
        console.log(`  다시 연결 (${e.message})\n    ${log}`);
        if (/FATAL|crash|Force finishing/i.test(log)) check('앱이 스스로 멈추지 않음', false);
        if (!left--) throw e;
        await sleep(5000);
        if (!running()) start(); // 가상 기기의 시스템이나 구글 서비스가 재시작되면 앱도 함께 종료된다
      }
    }
  };
  await again(() => {});
  return { run: (fn, ...args) => again(() => now.run(fn, ...args)), close: () => now?.close() };
};
const open = async () => {
  const pid = await until('앱 실행', () => adb('shell', 'pidof', PKG));
  adb('forward', 'tcp:9222', `localabstract:webview_devtools_remote_${pid}`);
  const page = await until('화면 연결', async () => (await (await fetch('http://127.0.0.1:9222/json')).json()).find(p => p.url.includes('index.html')));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let id = 0; const wait = new Map();
  ws.onmessage = m => { const d = JSON.parse(m.data); wait.get(d.id)?.(d); wait.delete(d.id); };
  let closed = false; // 화면이 다시 만들어지면 연결이 끊긴다
  ws.onclose = () => { closed = true; for (const ok of wait.values()) ok({ closed }); };
  const send = (method, params) => new Promise(ok => { if (closed) return ok({ closed }); wait.set(++id, ok); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (fn, ...args) => {
    const { result, closed: lost } = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (lost) throw new Error(LOST);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  for (let i = 0; !(await run(() => document.readyState === 'complete' && document.querySelectorAll('.amt').length > 0)); i++) {
    if (i > 60) throw new Error('계산기가 표시되지 않음');
    await sleep(500);
  }
  await sleep(1500); await run(() => 1); // 잠시 뒤에도 연결이 살아 있는지
  return { run, close: () => ws.close() };
};

/** 화면을 조작해 무작위 금액을 계산하고(세 번에 한 번은 임대료 인상률 적용), 오차 없는 정수 계산과 비교한다. */
const verify = count => {
  const $ = i => document.getElementById(i), bad = [];
  let r = 20261224; const rnd = n => (r = (r * 1103515245 + 12345) % 2147483648, Math.floor(r / 65536) % n);
  const pick = (id, v) => { $(id).value = v; $(id).dispatchEvent(new Event('change', { bubbles: true })); };
  const type = (id, won) => { const e = $(id), t = String(Number(won) / 1000); e.value = t; e.setSelectionRange(t.length, t.length); e.dispatchEvent(new Event('input', { bubbles: true })); };
  const half = (n, d) => (2n * n + d) / (2n * d);
  const base = BigInt(Math.round(Number($('base').value) * 100)); // 0.01% 단위
  const raise = up => { const c = $('up-on'); if (c.checked !== up > 0n) c.click(); if (up) { $('up').value = String(up); $('up').dispatchEvent(new Event('input', { bubbles: true })); } };
  for (let i = 0; i < count; i++) {
    const house = i % 2 === 0, m = 'abc'[i % 3], up = i % 9 < 3 ? BigInt(1 + rnd(12)) : 0n, G = 100n + up; // 임대료 전체를 G/100배
    raise(up);
    pick('kind', house ? 'house' : 'shop'); pick('from', m === 'b' ? '전세' : '월세'); pick('to', m === 'a' ? '전세' : '월세');
    // 전환율 = R / 100000 (소수 없이)
    const h = base + 200n < 1000n ? base + 200n : 1000n, s = base * 45n < 12000n ? base * 45n : 12000n, R = house ? h * 10n : s, Q = 100000n;
    const x = BigInt(1 + rnd(900)) * 1000000n, y = BigInt(1 + rnd(400)) * 10000n, z = BigInt(rnd(900)) * 1000000n; // 원
    let n, d;
    if (m === 'a') { type('a1', x); type('a2', y); n = (x * R + y * 12n * Q) * G; d = R * 100n; }
    if (m === 'b') { const v = z < x ? z : x; type('b1', x); type('b2', v); n = (x * G - v * 100n) * R; d = 12n * Q * 100n; }
    if (m === 'c') { const v = z < x ? z : x; type('c1', x); type('c2', y); type('c3', v); n = (x * R + y * 12n * Q) * G - v * R * 100n; d = 12n * Q * 100n; }
    const want = Number(half(n, d * 1000n));
    const got = document.querySelector('.amt strong')?.textContent.replace(/[,천원]/g, '');
    if (Number(got) !== want) bad.push([house, m, Number(up), got, want]);
  }
  raise(5n); raise(0n); // 다음 시험을 위해 처음 값으로 되돌린다
  return bad;
};

/** 지금 화면에 보이는 창 */
const windows = () => adb('shell', 'dumpsys window windows || true').split(/(?=Window #\d+)/).filter(w => /isVisible=true|isOnScreen=true/.test(w)).map(w => w.match(/Window\{\S+ \S+ ([^}]+)\}/)?.[1]).filter(Boolean);
/** 누름이 앱에 오지 않았을 때: 그 순간의 화면과 시스템 기록을 남기고, 기본 설정 앱도 같은 현상인지 비교한다 */
let seen = 0;
const blocked = async () => {
  if (seen++) return '(기록 생략)';
  shot('blocked');
  const targets = () => adb('shell', 'dumpsys input || true').split('\n').filter(l => /^\s*\d+: name='/.test(l)).map(l => l.match(/name='\S+ ?([^']*)'/)?.[1] + (/NOT_VISIBLE/.test(l) ? '(안 보임)' : ''));
  const lost = () => { adb('logcat', '-c'); adb('shell', 'input', 'tap', '569', '1232'); return sleep(1000).then(() => /No new touched window|no focused window/.test(adb('logcat', '-d')) ? '누름 사라짐' : '누름 전달'); };
  const log = adb('logcat', '-d', '-v', 'time').split('\n').filter(l => /rentcalculator|InputDispatcher|SurfaceFlinger|SurfaceSync|BLAST|ANR|Watchdog|Transition/.test(l) && !/UntrustedWifi|servicemanager/.test(l)).slice(-40).map(l => l.slice(0, 260));
  const out = ['켜진 지 ' + adb('shell', 'cat /proc/uptime').split(' ')[0] + '초', '보이는 창: ' + windows().join(', '), '터치 대상: ' + targets().join(', '), ...log];
  out.push('다시 누름: ' + await lost());
  adb('shell', 'am', 'start', '-W', '-a', 'android.settings.SETTINGS'); await sleep(4000);
  out.push('기본 설정 앱: ' + await lost() + ' | 터치 대상: ' + targets().join(', '));
  adb('shell', 'am', 'force-stop', 'com.android.settings'); start(); await sleep(4000);
  out.push('돌아온 우리 앱: ' + await lost() + ' | 터치 대상: ' + targets().join(', '));
  return out.join('\n    ');
};

/** 실제 손가락처럼 화면의 해당 위치를 누른다. 앱 화면이 시작하는 높이는 기기 기록의 상태 표시줄 값이 틀릴 때가 있어 직접 읽는다 */
let top = null;
const tap = async (app, selector) => {
  top ??= await until('앱 화면 위치', () => { adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml'); return adb('shell', 'cat', '/sdcard/ui.xml').match(/class="android\.webkit\.WebView"[^>]*bounds="\[\d+,(\d+)\]/); }).then(m => Number(m[1]));
  const spot = await app.run(q => {
    const e = document.querySelector(q); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect();
    window.touched = null; addEventListener('pointerdown', t => { window.touched = [Math.round(t.clientX), Math.round(t.clientY)]; }, { capture: true, once: true });
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, dpr: devicePixelRatio };
  }, selector);
  adb('shell', 'input', 'tap', String(Math.round(spot.x * spot.dpr)), String(Math.round(spot.y * spot.dpr + top)));
  await sleep(500);
  const at = await app.run(() => window.touched);
  if (!at || Math.abs(at[0] - spot.x) > 3 || Math.abs(at[1] - spot.y) > 3) console.log(`  누른 자리가 어긋남 ${selector}: 목표 ${Math.round(spot.x)},${Math.round(spot.y)} 실제 ${at} (앱 화면 시작 ${top})\n    ${await blocked()}`);
};

/** 새로 연 화면이 맨 위에서 시작하는지. 아니면 원인을 알 수 있게 상태를 함께 남긴다 */
const atTop = async (app, when) => {
  const v = await app.run(() => ({ y: Math.round(scrollY), focus: document.activeElement.id || document.activeElement.tagName, w: innerWidth, h: innerHeight }));
  check(`맨 위부터 보임 (${when})`, v.y === 0, JSON.stringify(v));
};

mkdirSync(shots, { recursive: true });
adb('install', '-r', '-g', apk);
adb('shell', 'pm', 'clear', PKG);
adb('logcat', '-c');
start();
/** 화면에 나온 글자에 해당 문구가 있는지 (내부 연결 없이 확인) */
const visible = text => until(`"${text}" 표시`, () => {
  if (!running()) start();
  adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml');
  return adb('shell', 'cat', '/sdcard/ui.xml').includes(text);
}, 40).catch(() => false);
if (expected === 'notice') {
  check('오래된 WebView에서는 업데이트 안내가 나옴', await visible('Android System WebView'));
  shot('notice');
} else {
  let app = await connect();
  const env = await app.run(() => ({ ua: navigator.userAgent.match(/Chrome\/[\d.]+/)[0], w: innerWidth, h: innerHeight, dpr: devicePixelRatio, secure: isSecureContext }));
  console.log('기기', JSON.stringify(env));
  const status = () => until('자료 받기', () => app.run(() => { const m = document.getElementById('basis').textContent.match(/자동 갱신: ([^)]*)\)/)[1]; return m !== '확인 중' && m; }), 90);
  let net = await status(), tries = 1;
  for (; net !== '완료' && tries < 4; tries++) { // 가상 기기의 인터넷이 늦게 켜질 수 있어 앱을 다시 열어 본다
    console.log('  원인:', await app.run(url => fetch(url).then(r => 'HTTP ' + r.status, e => e.message), 'https://raw.githubusercontent.com/Jay-HK/rent-calculator/main/data/rates.json'),
      '| 기기 연결:', adb('shell', 'dumpsys connectivity | grep -m1 -oE "(NOT_)?VALIDATED" ; ping -c1 -W3 raw.githubusercontent.com 2>&1 | head -2 || true').replace(/\s+/g, ' '));
    app.close(); stop(); await sleep(8000); start(); app = await connect(); net = await status();
  }
  check('GitHub 자료 자동 갱신', net === '완료', `${net} (${tries}번째 실행)`);
  await sleep(1000); shot('1-light'); await atTop(app, '처음 열 때');
  check('처음 결과', await app.run(() => document.querySelector('.amt strong').textContent) === '278,571천원' || net !== '완료', await app.run(() => document.getElementById('res').innerText.replace(/\s+/g, ' ')));
  const bad = await app.run(verify, 600);
  check('무작위 계산 600회', bad.length === 0, bad.length ? JSON.stringify(bad.slice(0, 3)) : '모두 일치');
  check('조 단위 읽기', await app.run(() => { const $ = i => document.getElementById(i), old = $('kind').value; $('kind').value = 'house'; $('kind').dispatchEvent(new Event('change', { bubbles: true })); const e = document.querySelector('#in input'); e.value = '1234567890'; e.dispatchEvent(new Event('input', { bubbles: true })); const t = document.querySelector('.won').textContent; $('kind').value = old; $('kind').dispatchEvent(new Event('change', { bubbles: true })); return t; }) === '1조 2,345억 6,789만원');
  const limit = await app.run(() => {
    const $ = i => document.getElementById(i), set = (e, v, t) => { e.value = v; e.dispatchEvent(new Event(t, { bubbles: true })); }, row = () => document.querySelector('#cap .mine')?.textContent;
    set($('kind'), 'shop', 'change'); set($('from'), '월세', 'change'); set($('to'), '월세', 'change'); set($('c1'), '50000', 'input'); set($('c2'), '3000', 'input'); const rent = row();
    set($('from'), '전세', 'change'); set($('b1'), '300000', 'input'); const whole = row(); set($('kind'), 'house', 'change'); return [rent, whole, String(row())].join(' / ');
  });
  check('상가 기준금액 계산값', limit === '기준금액: 5,000만원 + (300만원 × 100)3억 5,000만원 / 기준금액: 기존전세금 3억원3억원 / undefined', limit);
  const marks = await app.run(() => {
    const $ = i => document.getElementById(i), set = (e, v, t) => { e.value = v; e.dispatchEvent(new Event(t, { bubbles: true })); }, read = () => [...document.querySelectorAll('#res dd')].map(d => d.querySelector('b').textContent + d.querySelector('.dir').getAttribute('aria-label')).join();
    set($('from'), '월세', 'change'); set($('to'), '월세', 'change'); set($('c1'), '50000', 'input'); set($('c2'), '1000', 'input'); set($('c3'), '50000', 'input'); const same = read(); set($('c3'), '100000', 'input'); const moved = read(); set($('to'), '전세', 'change'); return same + ' / ' + moved;
  });
  check('증감 표시', marks === '0변동 없음,0변동 없음 / 50,000증가,219감소' || net !== '완료', marks);
  check('입력칸 누름 높이 44', await app.run(() => [...document.querySelectorAll('select,#in .f,#rates .f,button')].filter(e => e.offsetParent && !e.closest('select')).every(e => e.getBoundingClientRect().height >= 43.9)));
  check('가로로 넘치지 않음', await app.run(() => document.documentElement.scrollWidth <= innerWidth));
  check('색이 정상으로 표시됨', await app.run(() => getComputedStyle(document.querySelector('header')).backgroundColor) === 'rgb(47, 75, 115)', await app.run(() => getComputedStyle(document.querySelector('header')).backgroundColor));
  check('결과 복사', await app.run(async () => { const $ = i => document.getElementById(i); $('copy').click(); await new Promise(r => setTimeout(r, 300)); return $('msg').textContent; }) === '복사했습니다.');

  // 앱을 완전히 껐다 켜도 입력이 남는지
  await app.run(() => { const $ = i => document.getElementById(i), set = (e, v, t) => { e.value = v; e.dispatchEvent(new Event(t, { bubbles: true })); }; set($('kind'), 'house', 'change'); set($('from'), '월세', 'change'); set($('to'), '전세', 'change'); set($('reg'), '서울', 'change'); set($('a1'), '123456', 'input'); });
  // 임대료 인상률: 실제 손가락으로 켜고, 칸을 눌러 새 숫자를 넣는다
  const raised = () => app.run(() => [document.getElementById('up-on').checked, document.getElementById('up').value, document.querySelector('#res p').firstChild.textContent].join(' '));
  const spot = () => app.run(() => Math.round(document.getElementById('up-on').getBoundingClientRect().top + scrollY)), before = await spot();
  await tap(app, '#raise label'); await sleep(1000);
  check('눌러서 임대료 인상률 켜기', await raised() === 'true 5 환산보증금 (임대료 5% 인상)', await raised());
  check('켜도 체크칸이 제자리에 있음', await spot() === before, `${before} → ${await spot()}`);
  await tap(app, '#up'); await sleep(2000); adb('shell', 'input', 'text', '3'); await sleep(1500); shot('6-raise');
  check('인상률을 눌러 3으로 바꾸기', await raised() === 'true 3 환산보증금 (임대료 3% 인상)', await raised());
  adb('shell', 'input', 'keyevent', '4'); await sleep(1000);
  await sleep(1500); app.close(); stop(); start(); app = await connect();
  check('앱을 껐다 켜도 입력 유지', await app.run(() => document.getElementById('a1').value + ' ' + document.getElementById('reg').value) === '123,456 서울', await app.run(() => document.getElementById('a1').value + ' ' + document.getElementById('reg').value));

  check('껐다 켜도 임대료 인상률 유지', (await raised()).startsWith('true 3 '), await raised());
  await tap(app, '#raise label'); await sleep(1000);
  check('눌러서 임대료 인상률 끄기', await raised() === 'false 3 환산보증금 (전세)', await raised());
  check('끄면 인상률 칸은 비활성으로 보임', await app.run(() => { const e = document.getElementById('up'); return e.disabled && e.offsetParent !== null; }));

  // 실제 손가락 입력과 키보드
  await tap(app, '#a2');
  await sleep(2000);
  adb('shell', 'input', 'text', '1500'); await sleep(1500); shot('2-keyboard');
  check('화면을 눌러 숫자 입력', await app.run(() => document.activeElement.id + ' ' + document.getElementById('a2').value) === 'a2 1,500', await app.run(() => document.activeElement.id + ' ' + document.getElementById('a2').value));
  check('입력칸이 키보드에 가리지 않음', await app.run(() => { const r = document.getElementById('a2').getBoundingClientRect(); return r.top >= 0 && r.bottom <= visualViewport.height; }));
  adb('shell', 'input', 'keyevent', '4'); await sleep(1000);

  // 계산근거의 링크는 휴대폰의 브라우저로 열리고, 앱은 그대로 남아 있어야 한다
  for (const [name, host] of [['기준금리', 'www.bok.or.kr'], ['전세가율', 'www.reb.or.kr'], ['과밀억제권역', 'www.law.go.kr']]) {
    let log = '';
    if (name === '과밀억제권역') await app.run(() => { const k = document.getElementById('kind'); k.value = 'shop'; k.dispatchEvent(new Event('change', { bubbles: true })); });
    const kept = await app.run(() => document.getElementById('a2').value);
    for (let n = 1; n <= 3 && !log; n++) {
      adb('logcat', '-c');
      await app.run(() => { window.hit = '누름 없음'; addEventListener('click', e => { window.hit = `${e.target.tagName} ${e.target.textContent.slice(0, 12)}`; }, { capture: true, once: true }); });
      const keyboard = adb('shell', 'dumpsys input_method | grep -o "mInputShown=[a-z]*" | head -1 || true');
      await tap(app, `.why a[href*="${host}"]`); await sleep(3000);
      log = adb('logcat', '-d').split('\n').find(l => l.includes('START u0') && l.includes('action.VIEW') && l.includes(host)) ?? '';
      if (!log) console.log(`  ${n}번째: 화면이 받은 것 = ${await app.run(() => window.hit)}, 키보드 ${keyboard}, 맨 앞 앱 = ${adb('shell', 'dumpsys activity activities | grep -m1 -oE "topResumedActivity=.*" || true').slice(0, 110)}`);
      start(); await sleep(1500);
    }
    check(`${name} 링크를 누르면 브라우저로 열림`, log !== '' && await app.run(() => document.getElementById('a2').value) === kept, log.match(/dat=\S+/)?.[0] ?? '열린 기록 없음');
  }

  await app.run(() => { const k = document.getElementById('kind'); k.value = 'house'; k.dispatchEvent(new Event('change', { bubbles: true })); });

  // 화면 돌리기
  adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0');
  adb('shell', 'settings', 'put', 'system', 'user_rotation', '1'); await sleep(3000); shot('3-landscape');
  check('화면을 돌려도 입력 유지', await app.run(() => innerWidth > innerHeight && document.getElementById('a2').value) === '1,500');
  adb('shell', 'settings', 'put', 'system', 'user_rotation', '0'); await sleep(2000); app.close(); stop();

  // 어두운 화면
  adb('shell', 'cmd', 'uimode', 'night', 'yes'); await sleep(2000);  adb('shell', 'input', 'keyevent', '20'); // 방향키를 눌러 손가락이 아닌 키보드 조작 상태에서 연다
  start(); app = await connect(); await sleep(1500); shot('4-dark'); await atTop(app, '어두운 화면으로 다시 열 때');
  const night = await app.run(() => ({ dark: matchMedia('(prefers-color-scheme:dark)').matches, bg: getComputedStyle(document.body).backgroundColor, ld: CSS.supports('color', 'light-dark(#000,#fff)') }));
  // 비활성 드롭박스의 글자가 어두운 바탕에 묻히지 않는지 (밝은 글자색이어야 한다)
  const dim = await app.run(() => { const $ = i => document.getElementById(i), old = $('kind').value, set = v => { $('kind').value = v; $('kind').dispatchEvent(new Event('change', { bubbles: true })); }; set('shop'); const c = getComputedStyle($('type')).color; set(old); return c; });
  check('어두운 화면의 비활성 글자', !night.ld || dim === 'rgb(181, 174, 167)', dim);
  check('어두운 화면', night.dark && night.bg === (night.ld ? 'rgb(23, 25, 28)' : 'rgb(243, 244, 245)'), JSON.stringify(night));
  adb('shell', 'cmd', 'uimode', 'night', 'no'); app.close(); stop();

  // 여러 번 열어도 첫 칸이 저절로 선택되어 화면이 밀리지 않는지
  const moved = [];
  for (let i = 0; i < 10; i++) {
    adb('shell', 'input', 'keyevent', '20'); start(); app = await connect();
    const v = await app.run(() => Math.round(scrollY) + ':' + document.activeElement.tagName);
    if (v !== '0:BODY') moved.push(v);
    app.close(); stop();
  }
  check('키보드 조작 상태에서 10번 열기', moved.length === 0, moved.length ? `${moved.length}번 밀림 ${moved}` : '모두 맨 위');

  // 인터넷이 없을 때
  adb('shell', 'svc', 'wifi', 'disable'); adb('shell', 'svc', 'data', 'disable'); await sleep(3000);
  start(); app = await connect();
  const off = await status(); await atTop(app, '인터넷 없이 다시 열 때');
  check('인터넷이 없어도 저장된 값으로 계산', off.startsWith('접속하지 못해') && await app.run(() => document.querySelectorAll('.amt').length > 0), off);
  adb('shell', 'svc', 'wifi', 'enable'); adb('shell', 'svc', 'data', 'enable'); app.close();
}

// 실제로 배포할 압축 버전도 열리는지
adb('uninstall', PKG); // 시험용과 서명이 달라 덮어쓸 수 없다
adb('install', release);
start();
check('배포용 앱 실행', await visible(expected === 'notice' ? 'Android System WebView' : '환산보증금'));
shot('5-release');

const crash = adb('logcat', '-d', '-s', 'AndroidRuntime:E', 'chromium:E');
check('앱이 멈춘 기록 없음', !/FATAL EXCEPTION/.test(crash) || !crash.includes(PKG), crash.split('\n').filter(l => /FATAL|Uncaught/.test(l)).slice(0, 3).join(' / '));
console.log(failed ? `실패 ${failed}건` : '모두 통과');
process.exit(failed ? 1 : 0);
