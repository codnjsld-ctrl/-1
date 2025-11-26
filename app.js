// ====== 전역 ======
let map, markers = [], routing, places = [], realtime = {};
let selectedFrom = null, selectedTo = null;
// ===== 실시간 위치 추적 =====
let watchId = null;
let userMarker = null;
let accuracyCircle = null;
let gotFirstFix = false;

// ===== 엘리베이터 레이어 =====
let elevatorLayer = null;
const elevatorIcon = L.icon({
  iconUrl:
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24">
      <rect x="3" y="3" width="18" height="18" rx="4" ry="4" fill="#2563eb"/>
      <path d="M8 7h8v10H8z" fill="#fff"/>
      <circle cx="12" cy="10" r="1.3" fill="#2563eb"/>
      <rect x="9" y="11.5" width="6" height="3.2" rx="0.6" fill="#2563eb"/>
      <rect x="10.2" y="15.2" width="3.6" height="0.9" rx="0.45" fill="#2563eb"/>
    </svg>`),
  iconSize: [24, 24],
  iconAnchor: [12, 12]
});

// ===== 자동문 레이어 =====
let doorLayer = null;
const doorIcon = L.icon({
  iconUrl:
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24">
      <rect x="3" y="3" width="18" height="18" rx="4" ry="4" fill="#10b981"/>
      <path d="M7 7h10v10H7z" fill="#fff"/>
      <rect x="8.2" y="7" width="1.4" height="10" fill="#10b981"/>
      <rect x="14.4" y="7" width="1.4" height="10" fill="#10b981"/>
    </svg>`),
  iconSize: [24, 24],
  iconAnchor: [12, 12]
});


// === 부드러운 좌표 애니메이션 유틸 ===
function easeInOut(t) {
  return t < 0.5 ? 2*t*t : -1 + (4 - 2*t)*t;
}

function animateLatLng(layer, fromLatLng, toLatLng, { duration = 700 } = {}) {
  return new Promise(resolve => {
    const start = performance.now();
    const [lat0, lng0] = fromLatLng;
    const [lat1, lng1] = toLatLng;

    function frame(now) {
      const t = Math.min((now - start) / duration, 1);
      const k = easeInOut(t);
      const lat = lat0 + (lat1 - lat0) * k;
      const lng = lng0 + (lng1 - lng0) * k;
      layer.setLatLng([lat, lng]);
      if (t < 1) requestAnimationFrame(frame);
      else resolve();
    }
    requestAnimationFrame(frame);
  });
}


// ===== 현재 위치 추적 (부드러운 마커 업데이트, 오토트랙 선택적) =====
let geoWatchId = null;
let myMarker = null;
let myAccuracy = null;
let lastPos = null;    // {lat, lng}
let isFirstFix = true;

function smoothMove(marker, from, to, duration = 600) {
  if (!from) { marker.setLatLng(to); return; }
  const start = performance.now();
  function tick(now) {
    const t = Math.min(1, (now - start) / duration);
    const lat = from.lat + (to.lat - from.lat) * t;
    const lng = from.lng + (to.lng - from.lng) * t;
    marker.setLatLng([lat, lng]);
    if (t < 1) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function ensureGeolocation() {
  if (!('geolocation' in navigator)) {
    alert('이 브라우저는 위치 기능을 지원하지 않아요.');
    return false;
  }
  return true;
}

function startGeoWatch() {
  if (!ensureGeolocation()) return;
  if (geoWatchId != null) return;

  geoWatchId = navigator.geolocation.watchPosition(onGeoSuccess, onGeoError, {
    enableHighAccuracy: true,
    maximumAge: 5000,
    timeout: 15000
  });
}

function stopGeoWatch() {
  if (geoWatchId != null) {
    navigator.geolocation.clearWatch(geoWatchId);
    geoWatchId = null;
  }
}

function onGeoSuccess(pos) {
  const { latitude: lat, longitude: lng, accuracy } = pos.coords;
  const cur = L.latLng(lat, lng);

  // 파란 점(현재 위치)
  if (!myMarker) {
    myMarker = L.circleMarker(cur, {
      radius: 6,
      fillColor: '#2563eb',
      color: '#ffffff',
      weight: 2,
      fillOpacity: 1
    }).addTo(map);
  } else {
    const prev = myMarker.getLatLng();
    smoothMove(myMarker, prev, cur, 600);
  }

  // 정확도 원
  if (!myAccuracy) {
    myAccuracy = L.circle(cur, {
      radius: accuracy || 15,
      color: '#2563eb',
      weight: 1,
      fillColor: '#2563eb',
      fillOpacity: 0.15
    }).addTo(map);
  } else {
    const prevAcc = myAccuracy.getLatLng();
    smoothMove(myAccuracy, prevAcc, cur, 600);
    myAccuracy.setRadius(Math.max(10, accuracy || 15));
  }

  // 화면 자동 이동 안 함
  lastPos = cur;
}

function onGeoError(err) {
  console.warn('Geolocation error:', err);
  if (err.code === 1) {
    alert('위치 권한이 거부되어 현재 위치를 표시할 수 없어요. 브라우저 설정에서 위치 접근을 허용해 주세요.');
  }
}

// 내 위치 버튼: 내가 원할 때만 화면을 현재 위치로 이동
(function bindLocateBtn(){
  const btn = document.getElementById('locateBtn');
  if (!btn) return;
  btn.addEventListener('click', ()=>{
    if (!lastPos) {
      startGeoWatch();
      return;
    }
    map.setView(lastPos, Math.max(map.getZoom(), 17), { animate: true });
  });
})();

// 페이지 로드 시 즉시 위치 추적 시작 (화면은 안 튐)
startGeoWatch();


// 프로필별 가중치(확장 여지)
const profile = {
  current: "default",
  set(v){ this.current = v; renderMarkers(); }
};

// ====== 유틸 ======
const $ = (sel)=>document.querySelector(sel);
function speak(text){
  if(!window.speechSynthesis) return alert("이 브라우저는 음성안내를 지원하지 않습니다.");
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "ko-KR";
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(u);
}
// 시각장애 모드로 전환하는 헬퍼
function activateVisionProfile() {
  profile.set('vision');        // 내부 상태 변경
  const select = document.getElementById('profile');
  if (select) select.value = 'vision';   // 셀렉트박스 UI도 시각장애로 맞추기
  speak('시각장애 이용자 모드가 활성화되었습니다.');
}bindUI

// 시각장애용 "세 번 탭" 제스처 초기화
function initVisionTripleTap() {
  let tapCount = 0;
  let lastTapTime = 0;
  const maxInterval = 600; // ms, 탭 사이 간격 허용값 (0.6초)

  function handleTap() {
    const now = Date.now();
    // 너무 오래 간격이 뜨면 카운트 초기화
    if (now - lastTapTime > maxInterval) {
      tapCount = 0;
    }
    tapCount++;
    lastTapTime = now;

    // 세 번 연속으로 들어오면 시각장애 모드 활성화
    if (tapCount === 3) {
      activateVisionProfile();
      tapCount = 0;
    }
  }

  // 모바일: 터치, PC: 클릭 둘 다 지원
  document.body.addEventListener('touchstart', handleTap);
  document.body.addEventListener('click', handleTap);
}

function amenityChips(a){
  const yesNo = (v)=> v ? "⭕" : "❌";
  return `
    <span class="marker-badge">엘베 ${yesNo(a.elevator)}</span>
    <span class="marker-badge">경사로 ${yesNo(a.ramp)}</span>
    <span class="marker-badge">자동문 ${yesNo(a.autoDoor)}</span>
  `;
}

// ====== 지도 초기화 ======
function initMap(){
  const catholicCenter = [37.4865, 126.8013];
  map = L.map('map').setView(catholicCenter, 18);

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 20,
    attribution: '&copy; OpenStreetMap'
  }).addTo(map);

  const coordBox = document.getElementById('coordbox');

  /* map.on('mousemove', (e) => {
    const { lat, lng } = e.latlng;
    coordBox.textContent = `lat,lng = ${lat.toFixed(6)}, ${lng.toFixed(6)}`;
  });

  map.on('click', async (e) => {
    const { lat, lng } = e.latlng;
    const text = `lat,lng = ${lat.toFixed(6)}, ${lng.toFixed(6)}`;

    L.circleMarker(e.latlng, { radius:6 }).addTo(map).bindPopup(text).openPopup();

    try { await navigator.clipboard.writeText(text); } catch(e){}
  }); */

  elevatorLayer = L.layerGroup().addTo(map);
  doorLayer = L.layerGroup().addTo(map);
}

// ====== 데이터 로드 ======
async function loadData(){
  const res = await fetch('data/places.json');
  const data = await res.json();
  places = data.places;
  realtime = data.realtime || {};
  renderMarkers();
  
}

// ====== 마커 렌더 ======
function renderMarkers(){
  markers.forEach(m=>map.removeLayer(m));
  markers = [];

  places.forEach(p=>{
    if(profile.current === 'wheelchair' && !(p.amenities.elevator || p.amenities.ramp)) return;

    const m = L.marker([p.lat, p.lng]).addTo(map);
    m.bindPopup(`
      <b>${p.name}</b><br/>
      ${amenityChips(p.amenities)}<br/>
      <small>${p.note || ""}</small><br/>
      <button onclick="setFrom('${p.id}')">출발로 설정</button>
      <button onclick="setTo('${p.id}')">도착으로 설정</button>
    `);
    m.on('click', ()=>{
      $('#info').innerHTML = `
        <h3>${p.name}</h3>
        ${amenityChips(p.amenities)}
        <p>${p.note || ""}</p>
      `;
      const searchInput = $('#search');
      if (searchInput) searchInput.value = p.name;
    });
    markers.push(m);
  });
}

window.setFrom = function(id){
  const p = places.find(x=>x.id===id);
  if(!p) return;
  selectedFrom = p;
  $('#from').value = p.name;
}
window.setTo = function(id){
  const p = places.find(x=>x.id===id);
  if(!p) return;
  selectedTo = p;
  $('#to').value = p.name;
}

// ====== 길찾기 ======
function route(){
  if(!selectedFrom || !selectedTo){
    return alert("출발지와 도착지를 모두 선택하세요.");
  }
  if(routing){ map.removeControl(routing); routing = null; }

  routing = L.Routing.control({
    waypoints: [
      L.latLng(selectedFrom.lat, selectedFrom.lng),
      L.latLng(selectedTo.lat, selectedTo.lng)
    ],
    lineOptions: { addWaypoints: false },
    router: L.Routing.osrmv1({ serviceUrl: 'https://router.project-osrm.org/route/v1' }),
    show: false
  }).addTo(map);

  routing.on('routesfound', function(e){
    const summary = e.routes[0].summary;
    const min = Math.round(summary.totalTime/60);
    $('#info').innerHTML += `<p><b>예상 소요:</b> ${min}분, ${(summary.totalDistance/1000).toFixed(2)} km</p>`;
    if(profile.current === 'vision'){
      speak(`경로를 안내합니다. 예상 소요 ${min}분입니다.`);
    }
  });
}

// === routes.json의 segments를 이어서 실제 경로를 만드는 유틸 ===
function buildRouteFromSegments(routeDef, data) {
  const { nodes, segments } = data;
  const latlngs = [];
  const stepTexts = [];
  const markerPoints = [];

  routeDef.segments.forEach((segId) => {
    const seg = segments.find(s => s.id === segId);
    if (!seg) return;

    const fromNode = nodes[seg.from];
    const toNode   = nodes[seg.to];
    if (!fromNode || !toNode) return;

    // polyline 좌표: 처음 from → 그 다음부터 to를 차례대로
    if (latlngs.length === 0) {
      latlngs.push([fromNode.lat, fromNode.lng]);
    }
    latlngs.push([toNode.lat, toNode.lng]);

    // 단계별 안내: 세그먼트 하나당 한 단계, 마커는 to 지점에 찍기
    markerPoints.push(toNode);
    stepTexts.push(
      seg.stepText || `${fromNode.name}에서 ${toNode.name}로 이동합니다.`
    );
  });

  return { latlngs, stepTexts, markerPoints };
}

// 괄호 뒤 " (K)" 같은 코드 제거 + 양쪽 공백 제거
function normalizePlaceName(s) {
  if (!s) return "";
  return s.split("(")[0].trim();
}

// 괄호 뒤 " (K)" 같은 코드 제거 + 양쪽 공백 제거
function normalizePlaceName(s) {
  if (!s) return "";
  return s.split("(")[0].trim();
}

// === 출발지/도착지 + 프로필로 맞는 route들을 찾고 지도에 그리기 ===
async function drawRouteForSelection(fromText, toText) {
  try {
    const fromKey = normalizePlaceName(fromText);
    const toKey   = normalizePlaceName(toText);

    // 🔹 마리아관 ↔ 니콜스관: 경로선 없이 안내문만 표시
    if (
      (fromKey === '마리아관' && toKey === '니콜스관') ||
      (fromKey === '니콜스관' && toKey === '마리아관')
    ) {
      // 기존 경로/핀 제거
      if (window._routeLayers) {
        window._routeLayers.forEach(l => map.removeLayer(l));
      }
      if (window._routePins) {
        window._routePins.forEach(p => map.removeLayer(p));
      }
      window._routeLayers = [];
      window._routePins = [];

      // 안내창 내용
      $('#info').innerHTML = `
        <h4>마리아관 ↔ 니콜스관 이동 안내</h4>
        <p>
          마리아관과 니콜스관은 건물 내부 통로로 서로 연결되어 있습니다.<br/>
          별도의 야외 이동 경로 없이 같은 건물처럼 이동하실 수 있습니다.
        </p>
      `;

      // 시각장애 모드일 때 음성 안내
      if (profile.current === 'vision') {
        speak('마리아관과 니콜스관은 건물 내부 통로로 서로 연결되어 있어, 별도의 야외 경로 없이 바로 이동하실 수 있습니다.');
      }
      return; // 여기서 함수 종료 (routes.json 사용 안 함)
    }

    // 🔻 나머지 출발지/도착지는 routes.json 기반 경로 사용
    const res = await fetch('data/routes.json?_=' + Date.now());
    const data = await res.json();
    const routes = data.routes || [];
    const prof = profile.current || 'default';

    // 1) 이 from/to + profile 에 해당하는 모든 경로 찾기
    let candidates = routes.filter(r =>
      normalizePlaceName(r.from) === fromKey &&
      normalizePlaceName(r.to) === toKey &&
      (r.profile === prof)
    );

    // 2) 없으면 profile 무시하고 기본 경로들 찾기
    if (!candidates.length) {
      candidates = routes.filter(r =>
        normalizePlaceName(r.from) === fromKey &&
        normalizePlaceName(r.to) === toKey &&
        (!r.profile || r.profile === 'default')
      );
    }

    if (!candidates.length) {
      alert('이 출발지/도착지 조합에 대한 사전 등록 경로가 없습니다.');
      return;
    }

    // 이전 경로들 제거
    if (window._routeLayers) {
      window._routeLayers.forEach(l => map.removeLayer(l));
    }
    if (window._routePins) {
      window._routePins.forEach(p => map.removeLayer(p));
    }
    window._routeLayers = [];
    window._routePins = [];

    const colors = ['#2563eb', '#f97316', '#10b981']; // 파랑, 주황, 초록

    let infoHtml = '';

    candidates.forEach((routeDef, idx) => {
      const built = buildRouteFromSegments(routeDef, data);
      if (!built.latlngs.length) return;

      const color = colors[idx % colors.length];

      // polyline 그리기
      const line = L.polyline(built.latlngs, {
        color,
        weight: idx === 0 ? 6 : 4,
        opacity: idx === 0 ? 0.95 : 0.75
      }).addTo(map);
      window._routeLayers.push(line);

      // 첫 번째 경로 기준으로만 지도 범위 맞추기
      if (idx === 0) {
        map.fitBounds(line.getBounds(), { padding: [40, 40] });
      }

      // 단계별 번호 마커는 첫 번째 경로에만 찍어서 덜 복잡하게
      if (idx === 0) {
        built.markerPoints.forEach((node, stepIdx) => {
          const icon = L.divIcon({
            className: 'step-pin',
            html: (stepIdx + 1).toString(),
            iconSize: [26, 26]
          });
          const pin = L.marker([node.lat, node.lng], { icon })
            .addTo(map)
            .bindPopup(
              `<b>${stepIdx + 1}단계</b><br>${node.name}<br>${built.stepTexts[stepIdx] || ''}`
            );
          window._routePins.push(pin);
        });
      }

      // 정보 패널 내용 누적
      const listHtml = built.stepTexts.map(t => `<li>${t}</li>`).join('');
      infoHtml += `
        <h4 style="margin-top:12px;margin-bottom:4px;">
          경로 ${idx + 1} : ${routeDef.title || (fromKey + ' → ' + toKey)}
        </h4>
        <ol class="steps">${listHtml}</ol>
      `;
    });

    if (!infoHtml) {
      alert('경로 데이터는 있지만, 세부 구간 정의가 올바르지 않습니다.');
      return;
    }

    // 정보 패널 갱신
    $('#info').innerHTML = infoHtml;

    // 시각장애 프로필이면 첫 번째 경로 기준으로 음성 안내
    if (profile.current === 'vision') {
      const firstTitle = candidates[0].title || (fromKey + '에서 ' + toKey + '로 가는 경로');
      speak(firstTitle + '를 포함해 ' + candidates.length + '개의 경로를 표시했습니다.');
    }
  } catch (e) {
    console.error('경로 로드 실패', e);
    alert('경로 데이터를 불러오는 중 오류가 발생했습니다.');
  }
}






function bindUI(){
  $('#profile').addEventListener('change', e => profile.set(e.target.value));

  // 출발/도착이 '정문' / 'M407'일 때만 고정경로 표시
    $('#routeBtn').addEventListener('click', () => {
    const from = $('#from').value.trim();
    const to = $('#to').value.trim();

    if (!from || !to) {
      alert('출발지와 도착지를 모두 선택해 주세요.');
      return;
    }

    // routes.json 기반 사전 정의 경로 사용
    drawRouteForSelection(from, to);
  });


  $('#ttsBtn').addEventListener('click', ()=>{
    const text = $('#info').innerText || '안내할 내용이 없습니다.';
    speak(text);
  });

  // 검색 엔터 (검색 input 있을 때만)
  const searchInput = $('#search');
  if (searchInput) {
    searchInput.addEventListener('keydown', (e)=>{
      if(e.key!=='Enter') return;
      const q = e.target.value.trim();
      const p = places.find(x=>x.name.includes(q));
      if(p){ map.setView([p.lat,p.lng], 19); }
    });
  }

  // 엘리베이터 아이콘 초기 로드
  loadElevators(); 

  // === 모바일 바텀시트 패널 제어 ===
  const panel = document.getElementById('panel');
  const handle = panel ? panel.querySelector('.sheet-handle') : null;

  if (panel && handle) {
    let currentState = 'half';

    function setPanelState(state) {
      panel.classList.remove('sheet-hidden', 'sheet-half', 'sheet-full');
      panel.classList.add('sheet-' + state);
      currentState = state;
    }

    // 초깃값: 모바일이면 half, 데스크탑이면 full
    if (window.matchMedia('(max-width: 768px)').matches) {
      setPanelState('half');
    } else {
      setPanelState('full');
    }

    // 클릭(탭)으로 반쯤 ↔ 전체 토글 (지금은 모바일에서만 동작)
    handle.addEventListener('click', () => {
      if (!window.matchMedia('(max-width: 768px)').matches) return;
      setPanelState(currentState === 'full' ? 'half' : 'full');
    });

    // 터치로 위/아래 스와이프 → 숨김 / 전체
    let startY = null;

    handle.addEventListener('touchstart', (e) => {
      if (!window.matchMedia('(max-width: 768px)').matches) return;
      startY = e.touches[0].clientY;
    });

    handle.addEventListener('touchmove', (e) => {
      if (startY === null) return;
      const dy = e.touches[0].clientY - startY;
      if (Math.abs(dy) < 40) return;

      if (dy > 0) {
        setPanelState('hidden');
      } else {
        setPanelState('full');
      }
      startY = null;
    });

    handle.addEventListener('touchend', () => {
      startY = null;
    });

    window.addEventListener('resize', () => {
      if (window.matchMedia('(max-width: 768px)').matches) {
        if (currentState === 'full' || currentState === 'half') return;
        setPanelState('half');
      } else {
        setPanelState('full');
      }
    });
  }

  // ===== 시각장애 이용자 안내 음성 + 세 번 터치 제스처 활성화 =====
  setTimeout(() => {
    speak('시각 장애 이용자라면 화면을 빠르게 세 번 터치해주세요.');
  }, 800);

  initVisionTripleTap();
}




// ===== 엘리베이터/자동문 로드 =====
async function loadElevators() {
  try {
    const res = await fetch('data/elevators.json');
    const data = await res.json();
    renderElevators(data.elevators || []);
  } catch (e) {
    console.warn('elevators.json 로드 실패', e);
  }
}

function renderElevators(list) {
  elevatorLayer.clearLayers();
  list.forEach(ev => {
    L.marker([ev.lat, ev.lng], { icon: elevatorIcon, zIndexOffset: 500 })
      .addTo(elevatorLayer)
      .bindPopup(
        `<b>엘리베이터</b><br/>lat: ${ev.lat},<br/>lng: ${ev.lng}`
      );
  });
}


async function loadDoors() {
  try {
    const res = await fetch('data/doors.json');
    const data = await res.json();
    renderDoors(data.doors || []);
  } catch (e) {
    console.warn('doors.json 로드 실패', e);
  }
}

function renderDoors(list) {
  doorLayer.clearLayers();
  list.forEach(d => {
    L.marker([d.lat, d.lng], { icon: doorIcon, zIndexOffset: 400 })
      .addTo(doorLayer)
      .bindPopup(`<b>자동문</b>`);
  });
}



// ====== 시작 ======
initMap();
loadData();
loadElevators(); 
loadDoors();
bindUI();
loadRealtime();
