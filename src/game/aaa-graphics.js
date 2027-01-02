/* AAA Graphics Pipeline — post-processing, IBL, sky, atmosphere (auto-applied on top of world.js) */
(function () {
  'use strict';
  if (window.__aaaInit) return;
  window.__aaaInit = true;
  var renderer = window.__renderer, scene = window.__scene3d, camera = window.__cam3d;
  if (!renderer || !scene || !camera || typeof THREE === 'undefined') return;
  var qs = window.location.search || '';
  if (/[?&]aaa=0/.test(qs)) return;

  var isWebGL2 = !!(renderer.capabilities && renderer.capabilities.isWebGL2);
  var LOW = /swiftshader|llvmpipe|software|basic render/i.test((function () { try { var gl = renderer.getContext(); var d = gl.getExtension('WEBGL_debug_renderer_info'); return d ? String(gl.getParameter(d.UNMASKED_RENDERER_WEBGL) || '') : ''; } catch (e) { return ''; } })());
  var mobile = window.isMobile === true || /Mobi|Android/i.test(navigator.userAgent || '');
  var quality = LOW ? 0.42 : (mobile ? 0.65 : 1);

  var cfg = window.__aaa = {
    enabled: true,
    bloom: (LOW || mobile) ? 0.35 : 0.62,
    threshold: 0.72,
    saturation: 1.09,
    contrast: 1.045,
    vignette: 0.22,
    grain: 0.018,
    exposure: 1.08,
    sky: true
  };
  try {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = cfg.exposure;
  } catch (e) { }

  var sunDir = new THREE.Vector3(-0.45, 0.62, -0.64).normalize();

  /* ---------- sky dome + environment (IBL) ---------- */
  var skyVert = [
    'varying vec3 vDir;',
    'void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }'
  ].join('\n');
  var skyFrag = [
    'varying vec3 vDir;',
    'uniform vec3 uTop; uniform vec3 uHorizon; uniform vec3 uBottom; uniform vec3 uSun; uniform float uTime;',
    'float hash(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }',
    'float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(hash(i),hash(i+vec2(1.0,0.0)),f.x), mix(hash(i+vec2(0.0,1.0)),hash(i+vec2(1.0,1.0)),f.x), f.y); }',
    'float fbm(vec2 p){ float v=0.0; float a=0.5; for(int i=0;i<4;i++){ v+=a*noise(p); p*=2.03; a*=0.5; } return v; }',
    'void main(){',
    '  vec3 d = normalize(vDir);',
    '  float h = d.y;',
    '  vec3 col = mix(uHorizon, uTop, smoothstep(0.0, 0.55, h));',
    '  col = mix(uBottom, col, smoothstep(-0.22, 0.015, h));',
    '  float sd = max(dot(d, normalize(uSun)), 0.0);',
    '  col += vec3(1.0, 0.86, 0.62) * pow(sd, 220.0) * 2.2;',
    '  col += vec3(1.0, 0.72, 0.42) * pow(sd, 7.0) * 0.28;',
    '  float cm = smoothstep(0.03, 0.22, h) * (1.0 - smoothstep(0.55, 0.85, h));',
    '  vec2 cp = d.xz / max(0.18, d.y + 0.18);',
    '  float cloud = fbm(cp * 1.7 + vec2(uTime * 0.006, 3.0));',
    '  cloud = smoothstep(0.52, 0.78, cloud) * cm;',
    '  col = mix(col, vec3(1.0, 0.96, 0.9), cloud * 0.55);',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');
  var skyUniforms = {
    uTop: { value: new THREE.Color(0x6f9fd8) },
    uHorizon: { value: new THREE.Color(0xffe2bc) },
    uBottom: { value: new THREE.Color(0xcfd6b6) },
    uSun: { value: sunDir.clone() },
    uTime: { value: 0 }
  };
  var skyMat = new THREE.ShaderMaterial({ uniforms: skyUniforms, vertexShader: skyVert, fragmentShader: skyFrag, side: THREE.BackSide, depthWrite: false, fog: false });
  var skyMesh = new THREE.Mesh(new THREE.SphereGeometry(360, 32, 20), skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -10;
  skyMesh.name = '__aaaSky';
  if (cfg.sky) scene.add(skyMesh);

  /* environment map for PBR reflections (generated from sky colours only) */
  try {
    var pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader && pmrem.compileEquirectangularShader();
    var envScene = new THREE.Scene();
    var envMat = new THREE.ShaderMaterial({ uniforms: { uTop: { value: skyUniforms.uTop.value }, uHorizon: { value: skyUniforms.uHorizon.value }, uBottom: { value: skyUniforms.uBottom.value }, uSun: { value: sunDir.clone() }, uTime: { value: 0 } }, vertexShader: skyVert, fragmentShader: skyFrag, side: THREE.BackSide });
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(20, 24, 16), envMat));
    var envRT = pmrem.fromScene(envScene, 0.04);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.9;
    pmrem.dispose();
  } catch (eEnv) { }

  /* ---------- lighting & shadow polish ---------- */
  var keyLight = window.__key;
  if (keyLight) {
    keyLight.shadow.radius = 3.5;
    keyLight.shadow.blurSamples = 12;
    keyLight.shadow.mapSize.set(LOW ? 1024 : 2048, LOW ? 1024 : 2048);
    keyLight.shadow.bias = -0.00035;
    keyLight.shadow.normalBias = 0.035;
  }

  /* ---------- art pass: terrain detail, water shaders, mountain ranges ---------- */
  var waterMats = [], detailTex, bumpTex, detailFine, worldRoot = window.__garden || scene;
  (function paintCanvas(size, fn) {
    var c = document.createElement('canvas'); c.width = c.height = size;
    var g = c.getContext('2d'); var img = g.createImageData(size, size); fn(img.data, size); g.putImageData(img, 0, 0);
    return c;
  })(256, function (d, S) {
    var seed = 1337; function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    var grid = []; for (var i = 0; i < 65 * 65; i++) grid.push(rnd());
    function val(x, y) { var ix = Math.floor(x) % 64, iy = Math.floor(y) % 64; var fx = x - Math.floor(x), fy = y - Math.floor(y); fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); var a = grid[iy * 65 + ix], b = grid[iy * 65 + ix + 1], c = grid[(iy + 1) * 65 + ix], e = grid[(iy + 1) * 65 + ix + 1]; return (a + (b - a) * fx) + ((c + (e - c) * fx) - (a + (b - a) * fx)) * fy; }
    for (var y = 0; y < S; y++) for (var x = 0; x < S; x++) {
      var u = x / S, v = y / S;
      var n = val(u * 8, v * 8) * 0.55 + val(u * 16, v * 16) * 0.3 + val(u * 32, v * 32) * 0.15;
      var o = (y * S + x) * 4;
      var g1 = 180 + n * 70; d[o] = g1; d[o + 1] = g1; d[o + 2] = g1; d[o + 3] = 255;
    }
  });
  detailTex = new THREE.CanvasTexture((function () {
    var c = document.createElement('canvas'); c.width = c.height = 256; var g = c.getContext('2d');
    var img = g.createImageData(256, 256); var seed = 7; function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    var grid = []; for (var i = 0; i < 33 * 33; i++) grid.push(rnd());
    function val(x, y) { var ix = Math.floor(x) % 32, iy = Math.floor(y) % 32; var fx = x - Math.floor(x), fy = y - Math.floor(y); fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); var a = grid[iy * 33 + ix], b = grid[iy * 33 + ix + 1], c = grid[(iy + 1) * 33 + ix], e = grid[(iy + 1) * 33 + ix + 1]; return (a + (b - a) * fx) + ((c + (e - c) * fx) - (a + (b - a) * fx)) * fy; }
    for (var y = 0; y < 256; y++) for (var x = 0; x < 256; x++) {
      var u = x / 256, v = y / 256;
      var n = val(u * 6, v *6) * 0.5 + val(u * 14, v * 14) * 0.3 + val(u * 34, v * 34) * 0.2;
      var b = 170 + n * 85, o = (y * 256 + x) * 4;
      img.data[o] = b; img.data[o + 1] = b; img.data[o + 2] = b; img.data[o + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    var t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; return t;
  })());
  detailTex.wrapS = detailTex.wrapT = THREE.RepeatWrapping;
  bumpTex = detailTex;
  detailFine = detailTex.clone(); detailFine.needsUpdate = true; detailFine.repeat.set(3, 3);

  /* water shader */
  function makeWater() {
    var uniforms = { uTime: { value: 0 }, uSunDir: { value: sunDir.clone() }, uDeep: { value: new THREE.Color(0x0d4f63) }, uShallow: { value: new THREE.Color(0x2b9bb0) }, uSky: { value: new THREE.Color(0xbcd9f2) } };
    var mat = new THREE.ShaderMaterial({
      uniforms: uniforms,
      vertexShader: 'varying vec3 vW; void main(){ vec4 wp = modelMatrix * vec4(position,1.0); vW = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }',
      fragmentShader: [
        'varying vec3 vW; uniform float uTime; uniform vec3 uSunDir; uniform vec3 uDeep; uniform vec3 uShallow; uniform vec3 uSky;',
        'void main(){',
        '  vec2 p = vW.xz;',
        '  float w1 = sin(p.x * 0.42 + uTime * 1.25) * 0.5 + sin(p.y * 0.55 - uTime * 1.05) * 0.5;',
        '  float w2 = sin((p.x + p.y) * 0.85 + uTime * 1.75) * 0.5 + sin((p.x - p.y) * 1.3 - uTime * 0.9) * 0.5;',
        '  vec3 n = normalize(vec3(w1 * 0.16, 1.0, w2 * 0.16));',
        '  vec3 v = normalize(cameraPosition - vW);',
        '  float fres = pow(1.0 - max(dot(v, n), 0.0), 3.0);',
        '  vec3 col = mix(uDeep, uShallow, clamp(0.35 + 0.25 * w1 + fres * 0.4, 0.0, 1.0));',
        '  col = mix(col, uSky, fres * 0.82);',
        '  vec3 hv = normalize(normalize(uSunDir) + v);',
        '  float spec = pow(max(dot(n, hv), 0.0), 300.0) * 2.2 + pow(max(dot(n, hv), 0.0), 36.0) * 0.18;',
        '  col += vec3(1.0, 0.9, 0.72) * spec;',
        '  float foam = smoothstep(0.62, 0.98, sin(p.x * 1.35 + uTime * 0.65) * sin(p.y * 1.45 - uTime * 0.7) * 0.5 + 0.5) * 0.07;',
        '  col += vec3(0.88, 0.96, 1.0) * foam;',
        '  gl_FragColor = vec4(col, 1.0);',
        '}'
      ].join('\n')
    });
    mat.color = new THREE.Color(0x1d7a8c);
    waterMats.push(mat);
    return mat;
  }

  /* improved far mountain ring */
  (function mountainRing() {
    var oldHills = [];
    worldRoot.traverse(function (o) { if (o.isMesh && o.material && o.material.color && o.geometry && o.geometry.type === 'ConeGeometry') { var hx = o.material.color.getHex(); if (hx === 0x8ba0b5 || hx === 0x7b93a8) oldHills.push(o); } });
    oldHills.forEach(function (o) { o.visible = false; });
    var geo = new THREE.ConeGeometry(1, 1, 26, 9, true);
    geo.translate(0, 0.5, 0);
    var pos = geo.attributes.position, colors = new Float32Array(pos.count * 3);
    var cLow = new THREE.Color(0x44605a), cRock = new THREE.Color(0x7f8d9a), cSnow = new THREE.Color(0xf2f6fb);
    for (var i = 0; i < pos.count; i++) {
      var x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      var a = Math.atan2(z, x);
      var cr = 1 + 0.22 * Math.sin(a * 3 + y * 6.0) + 0.12 * Math.sin(a * 7 - y * 11.0);
      pos.setX(i, x * cr); pos.setZ(i, z * cr);
      var t = y;
      var col = new THREE.Color();
      if (t < 0.45) col.copy(cLow).lerp(cRock, t / 0.45);
      else if (t < 0.78) col.copy(cRock);
      else col.copy(cRock).lerp(cSnow, Math.min(1, (t - 0.78) / 0.18));
      colors[i * 3] = col.r; colors[i * 3 + 1] = col.g; colors[i * 3 + 2] = col.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    var mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0.0 });
    var range = new THREE.Group(); range.name = '__aaaMountains';
    for (var k = 0; k < 34; k++) {
      var ang = (k / 34) * Math.PI * 2 + (k % 4) * 0.04;
      var r = 78 + (k % 7) * 9;
      var h = 13 + (k % 9) * 4.5;
      var m = new THREE.Mesh(geo, mat);
      m.position.set(Math.cos(ang) * r, -2.5, Math.sin(ang) * r);
      m.scale.set(13 + (k % 5) * 4.5, h, 11 + (k % 4) * 4.0);
      m.rotation.y = ang * 2.3 + k;
      m.castShadow = false; m.receiveShadow = false;
      range.add(m);
    }
    worldRoot.add(range);
  })();

  /* upgrade terrain + flat materials + water */
  worldRoot.traverse(function (o) {
    if (!o.isMesh || !o.material) return;
    var mats = Array.isArray(o.material) ? o.material : [o.material];
    for (var mi = 0; mi < mats.length; mi++) {
      var m = mats[mi];
      if (!m || !m.isMaterial) continue;
      var hx = m.color ? m.color.getHex() : -1;
      if (hx === 0x2c7d8f || hx === 0x1d7a8c || hx === 0x2b8fa6) {
        var wm = makeWater();
        if (Array.isArray(o.material)) o.material[mi] = wm; else o.material = wm;
        continue;
      }
      if (!m.isMeshStandardMaterial) continue;
      var g = o.geometry;
      if (m.vertexColors && g && g.attributes && g.attributes.position && g.attributes.position.count > 1500) {
        if (!g.attributes.uv) {
          var p = g.attributes.position, uv = new Float32Array(p.count * 2);
          for (var vi = 0; vi < p.count; vi++) { uv[vi * 2] = p.getX(vi) * 0.045; uv[vi * 2 + 1] = p.getZ(vi) * 0.045; }
          g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
        }
        m.map = detailTex; m.bumpMap = bumpTex; m.bumpScale = 0.6; m.roughness = Math.min(1, (m.roughness || 0.9) + 0.02); m.needsUpdate = true;
      } else if (!m.map && !m.transparent && hx !== -1 && hx !== 0xffffff && hx !== 0x000000 && g && g.attributes && g.attributes.uv && g.attributes.position && g.attributes.position.count < 600) {
        m.map = detailFine; m.bumpMap = detailFine; m.bumpScale = 0.35; m.needsUpdate = true;
      }
    }
  });

  /* atmosphere: match fog to horizon tint for aerial perspective */
  if (scene.fog) { scene.fog.color.set(0xd9d5bd); scene.fog.near = 58; scene.fog.far = 200; }

  /* ---------- dust motes particles ---------- */
  function makeSoftTex() {
    var c = document.createElement('canvas'); c.width = c.height = 64;
    var g = c.getContext('2d');
    var gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.35, 'rgba(255,244,220,0.55)');
    gr.addColorStop(1, 'rgba(255,244,220,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    var t = new THREE.CanvasTexture(c); t.needsUpdate = true; return t;
  }
  var dust = null, dustVel = null;
  try {
    var N = (LOW || mobile) ? 90 : 240;
    var pos = new Float32Array(N * 3);
    dustVel = new Float32Array(N * 3);
    for (var i = 0; i < N; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 46;
      pos[i * 3 + 1] = Math.random() * 14 + 0.4;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 46;
      dustVel[i * 3] = (Math.random() - 0.5) * 0.22;
      dustVel[i * 3 + 1] = Math.random() * 0.12 + 0.03;
      dustVel[i * 3 + 2] = (Math.random() - 0.5) * 0.22;
    }
    var dGeom = new THREE.BufferGeometry();
    dGeom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    var dMat = new THREE.PointsMaterial({ map: makeSoftTex(), size: 0.16, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending, color: 0xffe8c0, sizeAttenuation: true, fog: true });
    dust = new THREE.Points(dGeom, dMat);
    dust.frustumCulled = false;
    scene.add(dust);
  } catch (eDust) { }

  /* ---------- post-processing pipeline ---------- */
  var rtScene = null, rtBright = null, rtBlurA = null, rtBlurB = null, rtBlurA2 = null, rtBlurB2 = null;
  var fsScene, fsCam, quadMesh, matBright, matBlur, matComp;
  var rtW = 0, rtH = 0;
  var vsQuad = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

  function makeRT(w, h) {
    return new THREE.WebGLRenderTarget(Math.max(2, w), Math.max(2, h), { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false, type: THREE.HalfFloatType });
  }
  function getSize() {
    var size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    return size;
  }
  function ensureTargets() {
    var s = getSize();
    var w = Math.max(2, Math.floor(s.x * quality)), h = Math.max(2, Math.floor(s.y * quality));
    if (rtScene && w === rtW && h === rtH) return;
    rtW = w; rtH = h;
    if (rtScene) { rtScene.dispose(); rtBright.dispose(); rtBlurA.dispose(); rtBlurB.dispose(); rtBlurA2.dispose(); rtBlurB2.dispose(); }
    rtScene = new THREE.WebGLRenderTarget(w, h, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, format: THREE.RGBAFormat, depthBuffer: true, stencilBuffer: false, samples: (isWebGL2 && !LOW && !mobile) ? 4 : 0, type: THREE.HalfFloatType });
    var hw = Math.max(2, w >> 1), hh = Math.max(2, h >> 1);
    rtBright = makeRT(hw, hh);
    rtBlurA = makeRT(hw, hh);
    rtBlurB = makeRT(hw, hh);
    rtBlurA2 = makeRT(Math.max(2, hw >> 1), Math.max(2, hh >> 1));
    rtBlurB2 = makeRT(Math.max(2, hw >> 1), Math.max(2, hh >> 1));
  }

  function initPost() {
    fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    var geo = new THREE.PlaneGeometry(2, 2);
    fsScene = new THREE.Scene();
    matBright = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null }, uStep: { value: new THREE.Vector2(1 / 512, 1 / 512) }, uThreshold: { value: cfg.threshold } },
      vertexShader: vsQuad,
      fragmentShader: [
        'varying vec2 vUv; uniform sampler2D tDiffuse; uniform vec2 uStep; uniform float uThreshold;',
        'void main(){',
        '  vec3 c = vec3(0.0);',
        '  c += texture2D(tDiffuse, vUv + uStep * vec2(-1.0, -1.0)).rgb;',
        '  c += texture2D(tDiffuse, vUv + uStep * vec2( 1.0, -1.0)).rgb;',
        '  c += texture2D(tDiffuse, vUv + uStep * vec2(-1.0,  1.0)).rgb;',
        '  c += texture2D(tDiffuse, vUv + uStep * vec2( 1.0,  1.0)).rgb;',
        '  c *= 0.25;',
        '  float br = max(c.r, max(c.g, c.b));',
        '  float w = smoothstep(uThreshold, uThreshold + 0.35, br);',
        '  gl_FragColor = vec4(c * w, 1.0);',
        '}'
      ].join('\n'),
      depthTest: false, depthWrite: false
    });
    matBlur = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null }, uStep: { value: new THREE.Vector2(1 / 512, 0) } },
      vertexShader: vsQuad,
      fragmentShader: [
        'varying vec2 vUv; uniform sampler2D tDiffuse; uniform vec2 uStep;',
        'void main(){',
        '  vec3 c = texture2D(tDiffuse, vUv).rgb * 0.227027;',
        '  c += (texture2D(tDiffuse, vUv + uStep * 1.3846153846).rgb + texture2D(tDiffuse, vUv - uStep * 1.3846153846).rgb) * 0.3162162162;',
        '  c += (texture2D(tDiffuse, vUv + uStep * 3.2307692308).rgb + texture2D(tDiffuse, vUv - uStep * 3.2307692308).rgb) * 0.0702702703;',
        '  gl_FragColor = vec4(c, 1.0);',
        '}'
      ].join('\n'),
      depthTest: false, depthWrite: false
    });
    matComp = new THREE.ShaderMaterial({
      uniforms: { tScene: { value: null }, tBloom: { value: null }, tBloomWide: { value: null }, uBloom: { value: cfg.bloom }, uSat: { value: cfg.saturation }, uCon: { value: cfg.contrast }, uVig: { value: cfg.vignette }, uGrain: { value: cfg.grain }, uTime: { value: 0 } },
      vertexShader: vsQuad,
      fragmentShader: [
        'varying vec2 vUv;',
        'uniform sampler2D tScene; uniform sampler2D tBloom; uniform sampler2D tBloomWide;',
        'uniform float uBloom; uniform float uSat; uniform float uCon; uniform float uVig; uniform float uGrain; uniform float uTime;',
        'float rand(vec2 co){ return fract(sin(dot(co.xy, vec2(12.9898,78.233))) * 43758.5453); }',
        'void main(){',
        '  vec3 c = texture2D(tScene, vUv).rgb;',
        '  vec3 b = texture2D(tBloom, vUv).rgb * 0.65 + texture2D(tBloomWide, vUv).rgb * 0.55;',
        '  c += b * uBloom;',
        '  c = max(c, vec3(0.0));',
        '  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));',
        '  c = mix(vec3(l), c, uSat);',
        '  c = (c - 0.5) * uCon + 0.5;',
        '  c *= vec3(1.03, 1.0, 0.97);',
        '  c = max(c, vec3(0.0));',
        '  float v = smoothstep(0.25, 0.9, length(vUv - 0.5));',
        '  c *= 1.0 - uVig * v;',
        '  c += (rand(vUv * 421.0 + uTime) - 0.5) * uGrain;',
        '  gl_FragColor = vec4(pow(max(c, vec3(0.0)), vec3(1.0 / 2.2)), 1.0);',
        '}'
      ].join('\n'),
      depthTest: false, depthWrite: false
    });
    quadMesh = new THREE.Mesh(geo, matComp);
    fsScene.add(quadMesh);
  }
  function drawMat(mat, dst) {
    quadMesh.material = mat;
    renderer.setRenderTarget(dst);
    origRender(fsScene, fsCam);
  }
  function passBright(src, dst) {
    matBright.uniforms.tDiffuse.value = src.texture;
    matBright.uniforms.uStep.value.set(1 / src.width, 1 / src.height);
    matBright.uniforms.uThreshold.value = cfg.threshold;
    drawMat(matBright, dst);
  }
  function passBlur(src, dst, dirX, dirY) {
    matBlur.uniforms.tDiffuse.value = src.texture;
    matBlur.uniforms.uStep.value.set(dirX / dst.width, dirY / dst.height);
    drawMat(matBlur, dst);
  }
  function passComposite(time) {
    matComp.uniforms.tScene.value = rtScene.texture;
    matComp.uniforms.tBloom.value = rtBlurB.texture;
    matComp.uniforms.tBloomWide.value = rtBlurB2.texture;
    matComp.uniforms.uBloom.value = cfg.bloom;
    matComp.uniforms.uSat.value = cfg.saturation;
    matComp.uniforms.uCon.value = cfg.contrast;
    matComp.uniforms.uVig.value = cfg.vignette;
    matComp.uniforms.uGrain.value = cfg.grain;
    matComp.uniforms.uTime.value = time;
    drawMat(matComp, null);
  }

  var origRender = renderer.render.bind(renderer);
  var tAll = 0, lastT = performance.now();
  var aaaReady = false;
  function aaaRender(scene_, cam_) {
    if (!cfg.enabled) { origRender(scene_, cam_); return; }
    try {
      if (!aaaReady) { initPost(); aaaReady = true; }
      ensureTargets();
      var now = performance.now();
      var dt = Math.min(0.1, (now - lastT) / 1000); lastT = now; tAll += dt;

      if (dust && dustVel) {
        var posAttr = dust.geometry.attributes.position;
        var arr = posAttr.array, n = arr.length / 3;
        var tx = cam_.position.x, tz = cam_.position.z;
        for (var i = 0; i < n; i++) {
          var ix = i * 3;
          arr[ix] += dustVel[ix] * dt; arr[ix + 1] += dustVel[ix + 1] * dt; arr[ix + 2] += dustVel[ix + 2] * dt;
          if (arr[ix] - tx > 24) arr[ix] -= 48; else if (arr[ix] - tx < -24) arr[ix] += 48;
          if (arr[ix + 2] - tz > 24) arr[ix + 2] -= 48; else if (arr[ix + 2] - tz < -24) arr[ix + 2] += 48;
          if (arr[ix + 1] > 16) arr[ix + 1] = 0.3;
        }
        posAttr.needsUpdate = true;
      }
      skyUniforms.uTime.value = tAll;
      for (var wmI = 0; wmI < waterMats.length; wmI++) waterMats[wmI].uniforms.uTime.value = tAll;
      skyMesh.position.copy(cam_.position);

      renderer.setRenderTarget(rtScene);
      renderer.clear();
      origRender(scene_, cam_);
      renderer.setRenderTarget(null);

      passBright(rtScene, rtBright);
      passBlur(rtBright, rtBlurA, 1, 0);
      passBlur(rtBlurA, rtBlurB, 0, 1);
      if (!LOW) {
        passBlur(rtBlurB, rtBlurA, 1, 0);
        passBlur(rtBlurA, rtBlurB, 0, 1);
        /* downsample wide glow */
        passBlur(rtBlurB, rtBlurA2, 1, 0);
        passBlur(rtBlurA2, rtBlurB2, 0, 1);
        passBlur(rtBlurB2, rtBlurA2, 1.5, 0);
        passBlur(rtBlurA2, rtBlurB2, 0, 1.5);
      }
      /* final */
      passComposite(tAll);
    } catch (err) {
      cfg.enabled = false;
      window.__aaaError = String(err && err.stack || err);
      try { console.warn('[aaa] disabled:', window.__aaaError); } catch (e) { }
      renderer.setRenderTarget(null);
      origRender(scene_, cam_);
    }
  }
  renderer.render = aaaRender;
  window.__aaaRenderer = renderer;
})();