const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createGame(savedRun, hash = '', runtime = {}) {
  const elements = new Map();
  function element() {
    const listeners = {};
    const classes = new Set(['hidden']);
    return {
      style: {}, classList: {
        add: name => classes.add(name), remove: name => classes.delete(name),
        toggle(name, force) {
          if (force === undefined) force = !classes.has(name);
          if (force) classes.add(name); else classes.delete(name);
        },
        contains: name => classes.has(name)
      },
      children: [], parentElement: { getBoundingClientRect: () => ({ width: 1280, height: 720 }) },
      setAttribute(name, value) { this[name] = value; },
      addEventListener(type, handler) { listeners[type] = handler; },
      click() { listeners.click?.(); },
      emit(type, event) { listeners[type]?.(event); },
      appendChild(child) { this.children.push(child); },
      focus() {}, getContext() { return {}; }, setPointerCapture() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 1280, height: 720 }; }
    };
  }
  const document = {
    documentElement: element(),
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
    createElement: element
  };
  const data = new Map();
  if (savedRun) data.set('angry_dolphins_save_v2', JSON.stringify(savedRun));
  const localStorage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value)
  };
  const context = {
    document, localStorage, performance, requestAnimationFrame() {},
    setInterval, clearInterval, setTimeout, clearTimeout, AbortController, ...runtime
  };
  context.window = context;
  context.location = { href: `http://localhost/angry_dolphins.html${hash}`, hash };
  context.confirm = () => true;
  context.addEventListener = () => {};
  context.matchMedia = () => ({ matches: false });
  const html = fs.readFileSync(path.join(__dirname, '..', 'angry_dolphins.html'), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, 'inline game script is present');
  const marker = '  // The title preview must not overwrite the saved run.';
  assert.ok(script.includes(marker), 'test hook location is present');
  const hook = `  window.testGame = {
    buildStage, loadStage, update, launchLoadedDolphin, finishTurn, showResult, advanceAfterUpgrade,
    damageBody, activateDolphinAbility, getScoreMult, getTerrainY, getRenderOffsetY,
    screenToWorld, resize,
    openStagesModal, collideTerrain, collideCircleCircle, collideCircleBox, collideBoxBox,
    editor: {
      normalize: normalizeEditorDraft, build: buildEditorStage, encode: encodeEditorDraft,
      parse: parseEditorTransfer, open: openLevelEditor, place: editorPointerDown,
      move: moveEditorObject, remove: deleteSelectedEditorObject,
      placementOutline: editorPlacementOutline,
      start: startCustomLevel, restart: restartCurrentLevel,
      state: () => ({ draft: editorDraft, terrain: terrainPts, selected: editorSelectedId,
        mode: editorMode, custom: customPlayDraft, phase })
    },
    coop: {
      setup: (player = 1, stage = 0) => {
        coop = createCoopSession({ room: 'TEST01', token: 'test', player });
        coop.peer = true;
        startCoopStage(stage);
      },
      action: applyCoopAction, snapshot: coopSnapshot, apply: applyCoopSnapshot,
      layout: coopLayout, next: startCoopStage, anchor: coopAnchor,
      input: coopInput, updateStatus: updateCoopStatus, sync: () => syncCoop(coop),
      validate: validCoopSnapshot,
      state: () => ({ session: coop, phase })
    },
    names: STAGE_META_NAMES, tips: STAGE_TIPS,
    state: () => ({ enemies, currentStage, currentLoop, phase, pendingNextLoop, saveData,
      flyingDolphins, followDolphin, camX, targetCamX, stageMeta, blocks, loadedDolphin,
      queueDolphins, shotsUsed, waveIndex, lastGhostArc, score, failureReason, jellies,
      camZoom, gameCamZoom, introActive, viewW, worldWidth: WORLD_W }),
    bombs: () => ({ queue: customBombQueue, focus: customBombFocus, timer: customBombTimer }),
    setPhase: value => { phase = value; },
    setScore: value => { score = value; }
  };\n`;
  vm.runInNewContext(script.replace(marker, hook + marker), context);
  return { game: context.testGame, document, localStorage };
}

test('custom levels validate, build terrain and objects, and round-trip through share links', () => {
  const { game } = createGame({ settings: { effects: false } });
  const draft = game.editor.normalize({
    version: 1, name: '산호 시험장',
    terrain: [[-400, 700], [900, 520], [2015, 700]],
    objects: [
      { id: 'beam', type: 'block', material: 'stone', x: 700, y: 480, w: 120, h: 24 },
      { id: 'bottle', type: 'target', debrisType: 'bottle', x: 740, y: 440 },
      { id: 'jelly', type: 'jelly', axis: 'y', x: 980, y: 360 }
    ]
  });
  const built = game.editor.build(draft);
  assert.equal(game.getTerrainY(900), 520);
  assert.equal(built.blocks[0].material, 'stone');
  assert.equal(built.enemies[0].debrisType, 'bottle');
  assert.equal(built.jellies[0].axis, 'y');
  assert.equal(JSON.stringify(game.editor.parse(game.editor.encode(draft))), JSON.stringify(draft));
  assert.throws(() => game.editor.normalize({
    version: 1, terrain: [[0, 500], [100, 600]],
    objects: [{ type: 'target', x: 'invalid', y: 40 }]
  }), /좌표가 올바르지 않습니다/);
});

test('editor import reserves explicit IDs and deletes only the selected object after collision repair', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  const ids = ['object-2', '', 'object-2', 'object-3', 'object-2-2', 'x'.repeat(81), undefined, 'object-7'];
  game.editor.open({
    version: 1, targetRadius: 19, terrain: [[-400, 650], [2015, 650]],
    objects: ids.map((id, index) => ({ id, type: 'target', x: 650 + index * 60, y: 450 }))
  });
  const { draft } = game.editor.state();
  const repaired = Array.from(draft.objects, item => item.id);
  assert.equal(new Set(repaired).size, ids.length);
  for (const index of [0, 3, 4, 7]) assert.equal(repaired[index], ids[index]);
  assert.equal(JSON.stringify(game.editor.parse(game.editor.encode(draft))), JSON.stringify(draft));

  document.getElementById('editor-tool').value = 'select';
  game.editor.place({ x: 710, y: 450 });
  game.editor.remove();
  assert.deepEqual(Array.from(game.editor.state().draft.objects, item => item.id),
    repaired.filter(id => id !== repaired[1]));
  assert.deepEqual(Array.from(game.state().enemies, item => item.editorId), repaired.filter(id => id !== repaired[1]));
});

test('all target types use a TNT-sized hitbox in campaign, editor, and co-op', () => {
  const { game } = createGame({ settings: { effects: false } });
  for (const loop of [1, 2]) {
    for (let stage = 0; stage < 20; stage++) {
      const built = game.buildStage(stage, loop);
      assert.ok(built.enemies.every(enemy => enemy.r === 19));
    }
    for (const stage of [9, 19]) {
      const built = game.buildStage(stage, loop, 1);
      assert.ok(built.enemies.every(enemy => enemy.r === (enemy.enemyType === 'boss' ? 22 : 19)));
    }
  }
  game.editor.open({
    version: 1, targetRadius: 19, terrain: [[-400, 650], [2015, 650]],
    objects: ['bottle', 'can', 'bag'].map((debrisType, i) =>
      ({ id: debrisType, type: 'target', debrisType, x: 700 + i * 70, y: 450 }))
  });
  assert.ok(game.state().enemies.every(enemy => enemy.r === 19));
  for (let stage = 0; stage < 6; stage++) {
    game.coop.setup(1, stage);
    assert.ok(game.state().enemies.every(enemy => enemy.r === 19));
  }
});

test('legacy custom targets grow without sinking into terrain, shelves, or one another', () => {
  const { game } = createGame({ settings: { effects: false } });
  const legacy = {
    version: 1, name: '기존 레벨', terrain: [[-400, 650], [2015, 650]],
    objects: [
      { id: 'beam', type: 'block', material: 'wood', x: 700, y: 450, w: 100, h: 20 },
      { id: 'on-beam', type: 'target', debrisType: 'bottle', x: 700, y: 429.5 },
      { id: 'ground-a', type: 'target', debrisType: 'can', x: 900, y: 639.5 },
      { id: 'ground-b', type: 'target', debrisType: 'bag', x: 921, y: 639.5 }
    ]
  };
  const migrated = game.editor.normalize(legacy);
  assert.equal(migrated.targetRadius, 19);
  assert.equal(migrated.objects.find(item => item.id === 'on-beam').y, 421);
  const built = game.editor.build(migrated);
  for (const enemy of built.enemies) {
    assert.equal(enemy.r, 19);
    const ground = game.collideTerrain(enemy);
    assert.ok(!ground || ground.contacts.every(contact => contact.pen <= 0.05));
    for (const block of built.blocks) assert.equal(game.collideCircleBox(enemy, block), null);
  }
  assert.equal(game.collideCircleCircle(built.enemies[1], built.enemies[2]), null);
  assert.equal(JSON.stringify(game.editor.normalize(migrated)), JSON.stringify(migrated));
});

test('editor warns and prevents play when an imported enlarged target still overlaps', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  const draft = {
    version: 1, targetRadius: 19, terrain: [[-400, 650], [2015, 650]],
    objects: [
      { id: 'beam', type: 'block', material: 'wood', x: 700, y: 450, w: 100, h: 20 },
      { id: 'target', type: 'target', x: 700, y: 450, debrisType: 'can' }
    ]
  };
  game.editor.open(draft);
  assert.match(document.getElementById('editor-status').textContent, /표적이 겹칩니다/);
  assert.throws(() => game.editor.start(draft), /표적이 겹칩니다/);
});

test('opening a shared level preserves its targets and editor state at startup', () => {
  const draft = {
    version: 1, name: '공유 레벨', terrain: [[-400, 650], [2015, 650]],
    objects: [{ id: 'target', type: 'target', debrisType: 'can', x: 900, y: 600 }]
  };
  const hash = `#level=${encodeURIComponent(JSON.stringify(draft))}`;
  const { game } = createGame({ settings: { effects: false } }, hash);
  assert.equal(game.editor.state().mode, true);
  assert.equal(game.editor.state().phase, 'editor');
  assert.equal(game.state().enemies.length, 1);
  assert.equal(game.state().enemies[0].debrisType, 'can');
});

test('editor places, moves, deletes objects and saves and reloads a custom level locally', () => {
  const { game, document, localStorage } = createGame({ settings: { effects: false } });
  game.editor.open();
  document.getElementById('editor-tool').value = 'wood-h';
  game.editor.place({ x: 680, y: 410 });
  let state = game.editor.state();
  assert.equal(state.draft.objects.length, 1);
  const id = state.draft.objects[0].id;

  document.getElementById('editor-tool').value = 'select';
  game.editor.place({ x: 680, y: 410 });
  game.editor.move({ x: 735, y: 455 });
  assert.deepEqual([state.draft.objects[0].x, state.draft.objects[0].y], [735, 455]);
  game.editor.remove();
  assert.equal(game.editor.state().draft.objects.length, 0);

  document.getElementById('editor-tool').value = 'terrain';
  game.editor.place({ x: 850, y: 510 });
  assert.ok(game.editor.state().terrain.some(([x, y]) => x === 850 && y === 510));
  document.getElementById('editor-name').value = '저장 테스트';
  document.getElementById('editor-name').emit('input');
  document.getElementById('btn-editor-save').click();
  assert.ok(localStorage.getItem('angry_dolphins_custom_level_v1'));
  document.getElementById('editor-name').value = '변경 전';
  document.getElementById('btn-editor-load').click();
  state = game.editor.state();
  assert.equal(state.draft.name, '저장 테스트');
  assert.equal(state.mode, true);
  assert.notEqual(id, undefined);
});

test('enemy placement works via canvas input and persists into the playable level', () => {
  const { game, document, localStorage } = createGame({ settings: { effects: false } });
  game.editor.open();
  document.getElementById('btn-editor-target').click();
  const panel = document.getElementById('editor-panel');
  assert.equal(panel.classList.contains('is-placing'), true);
  assert.equal(document.getElementById('editor-tool').value, 'target-bottle');

  const canvas = document.getElementById('game-canvas');
  canvas.emit('pointerdown', { clientX: 700, clientY: 400, pointerId: 1, pointerType: 'mouse' });
  canvas.emit('pointermove', { clientX: 720, clientY: 410, pointerId: 1, pointerType: 'mouse' });
  canvas.emit('pointerup', { clientX: 720, clientY: 410, pointerId: 1, pointerType: 'mouse' });
  assert.equal(game.editor.state().draft.objects.length, 1);
  assert.equal(game.state().enemies.length, 1);
  const enemy = game.state().enemies[0];
  assert.equal(enemy.debrisType, 'bottle');
  assert.equal(enemy.x, game.editor.state().draft.objects[0].x);

  document.getElementById('btn-editor-reopen').click();
  assert.equal(panel.classList.contains('is-placing'), false);
  document.getElementById('btn-editor-save').click();
  const saved = JSON.parse(localStorage.getItem('angry_dolphins_custom_level_v1'));
  assert.equal(saved.objects[0].type, 'target');
  document.getElementById('btn-editor-load').click();
  document.getElementById('btn-editor-play').click();
  assert.equal(game.state().phase, 'aim');
  assert.equal(game.state().enemies.length, 1);
  assert.equal(game.state().enemies[0].debrisType, 'bottle');
});

test('editor rejects overlapping placement and movement but allows touching', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  game.editor.open();
  const tool = document.getElementById('editor-tool');
  tool.value = 'wood-h';
  game.editor.place({ x: 700, y: 450 });
  tool.value = 'target-can';
  game.editor.place({ x: 700, y: 450 });
  assert.equal(game.editor.state().draft.objects.length, 1);
  game.editor.move({ x: 760, y: 400 });
  assert.equal(game.state().blocks[0].x, 700);
  game.editor.place({ x: 700, y: 421 });
  const [block, target] = game.editor.state().draft.objects;
  assert.equal(block.x, 700);
  assert.equal(target.y, 421);
  game.editor.move({ x: 700, y: 440 });
  assert.equal(target.y, 421);
  game.editor.move({ x: 760, y: 400 });
  assert.equal(target.x, 760);
  assert.equal(game.state().blocks[0].x, 700);
  assert.equal(game.state().enemies[0].x, 760);
});

test('editor placement outline appears for placement and selection but not other modes', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  game.editor.open();
  const tool = document.getElementById('editor-tool');
  tool.value = 'select';
  assert.equal(game.editor.placementOutline(), null);
  document.getElementById('btn-editor-place').click();
  assert.ok(game.editor.placementOutline());
  document.getElementById('btn-editor-reopen').click();
  assert.equal(game.editor.placementOutline(), null);
  document.getElementById('btn-editor-eraser').click();
  assert.equal(game.editor.placementOutline(), null);
  tool.value = 'terrain';
  tool.emit('change');
  assert.equal(game.editor.placementOutline(), null);
  document.getElementById('btn-editor-target').click();
  assert.ok(game.editor.placementOutline());
  game.editor.place({ x: 800, y: 450 });
  document.getElementById('btn-editor-play').click();
  assert.equal(game.state().phase, 'aim');
  assert.equal(game.editor.placementOutline(), null);
});

test('editor placement outline follows footprint and updates after terrain editing', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  game.editor.open();
  const tool = document.getElementById('editor-tool');
  tool.value = 'wood-v';
  tool.emit('change');
  let outline = game.editor.placementOutline();
  assert.deepEqual(Array.from(outline[0]), [-350, 600]);
  assert.deepEqual(Array.from(outline.at(-1)), [2015, 600]);
  assert.ok(outline.every(([, y]) => y === 600));

  tool.value = 'terrain';
  tool.emit('change');
  game.editor.place({ x: 800, y: 500 });
  tool.value = 'wood-v';
  tool.emit('change');
  outline = game.editor.placementOutline();
  assert.ok(outline.some(([x, y]) => x === 810 && y === 450));
  game.editor.place({ x: 810, y: 620 });
  assert.equal(game.editor.state().draft.objects[0].y, 450);
  tool.value = 'select';
  tool.emit('change');
  assert.ok(game.editor.placementOutline().some(([x, y]) => x === 810 && y === 450));
});

test('editor placement outline matches circle snapping where slopes cross', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  game.editor.open({
    version: 1, targetRadius: 19, objects: [],
    terrain: [[-400, 650], [781, 600], [800, 650], [819, 620], [2015, 620]]
  });
  document.getElementById('btn-editor-target').click();
  const outline = game.editor.placementOutline();
  const bend = outline.find(([x]) => Math.abs(x - 807.6) < 1e-8);
  assert.ok(bend);
  assert.ok(Math.abs(bend[1] - 601) < 1e-8);
  game.editor.place({ x: 807.6, y: 900 });
  assert.ok(Math.abs(game.editor.state().draft.objects[0].y - bend[1]) < 1e-8);
});

test('selection drag retains the original pointer offset', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  game.editor.open();
  const tool = document.getElementById('editor-tool');
  tool.value = 'wood-h';
  game.editor.place({ x: 700, y: 450 });
  tool.value = 'select';
  game.editor.place({ x: 735, y: 455 });
  game.editor.move({ x: 760, y: 475 });
  assert.equal(game.editor.state().draft.objects[0].x, 725);
  assert.equal(game.editor.state().draft.objects[0].y, 470);
});

test('eraser deletes only tapped objects and does not erase on a pinch or drag', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  game.editor.open({
    version: 1, name: '지우개', terrain: [[-400, 650], [2015, 650]],
    objects: [
      { id: 'beam', type: 'block', material: 'wood', x: 700, y: 450, w: 100, h: 20 },
      { id: 'target', type: 'target', debrisType: 'can', x: 900, y: 450 },
      { id: 'jelly', type: 'jelly', axis: 'x', x: 1100, y: 450 }
    ]
  });
  const canvas = document.getElementById('game-canvas');
  const eraser = document.getElementById('editor-eraser');
  document.getElementById('btn-editor-eraser').click();
  assert.equal(document.getElementById('editor-tool').value, 'erase');
  assert.equal(document.getElementById('editor-panel').classList.contains('is-placing'), true);
  const toScreen = (x, y) => ({
    clientX: (x - game.state().camX) * game.state().camZoom,
    clientY: y * game.state().camZoom + game.getRenderOffsetY()
  });
  const emit = (type, id, x, y, pointerType = 'touch') =>
    canvas.emit(type, { type, pointerId: id, pointerType, ...toScreen(x, y) });

  emit('pointerdown', 1, 900, 450);
  assert.equal(eraser.classList.contains('hidden'), false);
  emit('pointerdown', 2, 1000, 450);
  emit('pointerup', 2, 1000, 450);
  emit('pointerup', 1, 900, 450);
  assert.equal(game.editor.state().draft.objects.length, 3);

  emit('pointerdown', 3, 900, 450);
  emit('pointercancel', 3, 900, 450);
  assert.equal(game.editor.state().draft.objects.length, 3);
  emit('pointerdown', 8, 900, 450);
  emit('pointermove', 8, 1000, 450);
  emit('pointermove', 8, 900, 450);
  emit('pointerup', 8, 900, 450);
  assert.equal(game.editor.state().draft.objects.length, 3);
  emit('pointerdown', 4, 700, 500);
  emit('pointerup', 4, 700, 500);
  assert.equal(game.editor.state().draft.objects.length, 3);
  emit('pointerdown', 5, 745, 450);
  emit('pointerup', 5, 745, 450);
  assert.deepEqual(Array.from(game.editor.state().draft.objects, item => item.id), ['target', 'jelly']);
  emit('pointerdown', 6, 900, 450);
  emit('pointerup', 6, 900, 450);
  emit('pointerdown', 7, 1100, 450);
  emit('pointerup', 7, 1100, 450);
  assert.equal(game.editor.state().draft.objects.length, 0);
  assert.equal(eraser.classList.contains('hidden'), true);
  document.getElementById('editor-tool').value = 'select';
  document.getElementById('editor-tool').emit('change');
  assert.equal(canvas.classList.contains('eraser-mode'), false);
});

test('editor enforces its object limit while preserving legacy drafts and clears only the working level', () => {
  const { game, document, localStorage } = createGame({ settings: { effects: false } });
  const draft = { version: 1, name: '기존', terrain: [[-400, 650], [2015, 650]],
    objects: Array.from({ length: 61 }, (_, i) =>
      ({ id: `t${i}`, type: 'target', x: 400 + i * 20, y: 400, debrisType: 'can' })) };
  game.editor.open(draft);
  assert.equal(document.getElementById('editor-count').textContent, '오브젝트 61/60');
  document.getElementById('editor-tool').value = 'target-can';
  game.editor.place({ x: 500, y: 250 });
  assert.equal(game.editor.state().draft.objects.length, 61);
  assert.throws(() => game.editor.start(draft), /60개 이하/);
  game.editor.open({ ...draft, objects: draft.objects.slice(0, 60) });
  game.editor.place({ x: 500, y: 250 });
  assert.equal(game.editor.state().draft.objects.length, 60);
  game.editor.open(draft);
  document.getElementById('btn-editor-save').click();
  const saved = localStorage.getItem('angry_dolphins_custom_level_v1');
  document.getElementById('btn-editor-clear').click();
  assert.equal(game.editor.state().draft.objects.length, 0);
  assert.equal(game.editor.state().terrain.length, 2);
  assert.equal(localStorage.getItem('angry_dolphins_custom_level_v1'), saved);
});

test('terrain brush stops at the 300-point limit', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  const terrain = [[-400, 650]];
  for (let i = 0; i < 298; i++) terrain.push([-390 + i * 7, 650]);
  terrain.push([2015, 650]);
  game.editor.open({ version: 1, name: '지형', terrain, objects: [] });
  document.getElementById('editor-tool').value = 'terrain';
  game.editor.place({ x: 1800, y: 500 });
  assert.equal(game.editor.state().terrain.length, 300);
  assert.match(document.getElementById('editor-status').textContent, /300개/);
});

test('custom bombs detonate one by one in nearest order and delay turn completion', () => {
  const { game } = createGame({ settings: { effects: false } });
  const draft = { version: 1, name: '연쇄', terrain: [[-400, 650], [2015, 650]],
    objects: [
      { id: 'first', type: 'block', material: 'tnt', x: 900, y: 400, w: 38, h: 38 },
      { id: 'far', type: 'block', material: 'tnt', x: 1060, y: 400, w: 38, h: 38 },
      { id: 'near', type: 'block', material: 'tnt', x: 980, y: 400, w: 38, h: 38 },
      { id: 'target', type: 'target', x: 1600, y: 300, debrisType: 'can' }
    ] };
  game.editor.start(draft);
  for (let i = 0; i < 30; i++) game.update(0.016);
  const [first, far, near] = game.state().blocks;
  game.damageBody(first, 100000);
  game.update(0.016);
  assert.equal(first.dead, true);
  assert.equal(near.dead, false);
  assert.equal(far.dead, false);
  assert.ok(game.bombs().queue.includes(near));
  assert.ok(game.bombs().queue.includes(far));
  assert.equal(game.bombs().focus.x, first.x);
  game.finishTurn();
  assert.equal(game.state().phase, 'aim');
  game.damageBody(game.state().enemies[0], 100000);
  game.setPhase('settle');
  for (let i = 0; i < 18; i++) game.update(0.016);
  assert.equal(near.dead, false);
  game.update(0.016);
  assert.equal(near.dead, true);
  assert.equal(far.dead, false);
  assert.equal(game.state().phase, 'settle');
  assert.equal(game.bombs().focus.x, near.x);
  for (let i = 0; i < 18; i++) game.update(0.016);
  assert.equal(far.dead, false);
  game.update(0.016);
  assert.equal(far.dead, true);
  assert.equal(game.bombs().focus.x, far.x);
  game.editor.restart();
  assert.equal(game.bombs().queue.length, 0);
  assert.equal(game.bombs().focus, null);
});

test('campaign bombs retain immediate explosions', () => {
  const { game } = createGame({ settings: { effects: false } });
  let bomb;
  for (let stage = 0; stage < 20 && !bomb; stage++) {
    game.loadStage(stage, 1, false);
    bomb = game.state().blocks.find(block => block.material === 'tnt');
  }
  assert.ok(bomb);
  for (let i = 0; i < 30; i++) game.update(0.016);
  game.damageBody(bomb, 100000);
  assert.equal(bomb.dead, true);
  assert.equal(game.bombs().queue.length, 0);
});

test('targets tapped or dragged below the seafloor remain above the terrain', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  game.editor.open();
  document.getElementById('editor-tool').value = 'target-bag';
  game.editor.place({ x: 900, y: 720 });
  assert.equal(game.state().enemies[0].y, game.getTerrainY(900) - 19);
  game.editor.move({ x: 950, y: 800 });
  assert.equal(game.state().enemies[0].y, game.getTerrainY(950) - 19);
  assert.equal(game.editor.state().draft.objects[0].y, game.state().enemies[0].y);
});

test('playing and restarting a custom level keeps its layout without changing campaign progress', () => {
  const { game } = createGame({ settings: { effects: false } });
  const savedRunBefore = JSON.stringify(game.state().saveData.run);
  const draft = game.editor.normalize({
    version: 1, name: '내 레벨', terrain: [[-400, 680], [2015, 680]],
    objects: [{ id: 'target', type: 'target', debrisType: 'can', x: 900, y: 620 }]
  });
  game.editor.start(draft);
  assert.equal(game.editor.state().phase, 'aim');
  assert.equal(game.editor.state().custom.name, '내 레벨');
  assert.equal(game.state().enemies[0].debrisType, 'can');
  game.launchLoadedDolphin(-80, 35);
  game.editor.restart();
  assert.equal(game.editor.state().phase, 'aim');
  assert.equal(game.state().enemies[0].debrisType, 'can');
  assert.equal(JSON.stringify(game.state().saveData.run), savedRunBefore);
});

test('co-op stages have separate, non-overlapping targets and structures', () => {
  const { game } = createGame({ settings: { effects: false } });
  for (let stage = 0; stage < 6; stage++) {
    game.coop.setup(1, stage);
    const { blocks, enemies } = game.state();
    assert.ok(enemies.length >= 4);
    assert.ok(enemies.some(enemy => enemy.x < 1050));
    assert.ok(enemies.some(enemy => enemy.x > 1050));
    const bodies = [...blocks, ...enemies, ...game.coop.snapshot().boulders];
    for (let i = 0; i < bodies.length; i++) {
      const ground = game.collideTerrain(bodies[i]);
      assert.ok(!ground || ground.contacts.every(c => c.pen <= 1),
        `coop ${stage + 1}: ${bodies[i].editorId} terrain ${JSON.stringify(ground?.contacts)}`);
      for (let j = i + 1; j < bodies.length; j++) {
        const a = bodies[i], b = bodies[j];
        const hit = a.shape === 'circle' && b.shape === 'circle'
          ? game.collideCircleCircle(a, b)
          : a.shape === 'circle' ? game.collideCircleBox(a, b, false)
            : b.shape === 'circle' ? game.collideCircleBox(b, a, true)
              : game.collideBoxBox(a, b);
        assert.ok(!hit || hit.contacts.every(c => c.pen <= 1),
          `coop ${stage + 1}: ${a.editorId} overlaps ${b.editorId}`);
      }
    }
  }
});

test('co-op maps have distinct hills, reefs, hazards and synchronized moving jellyfish', () => {
  const { game } = createGame({ settings: { effects: false } });
  const terrains = new Set();
  for (let stage = 0; stage < 6; stage++) {
    game.coop.setup(1, stage);
    const initial = game.coop.snapshot();
    terrains.add(JSON.stringify(initial.terrain));
    assert.ok(initial.terrain.length >= 10);
    assert.ok(initial.terrain.some(([, y]) => y < 600));
    assert.ok(initial.blocks.some(block => block.material === 'tnt'));
    assert.ok(initial.jellies.length > 0);
    assert.ok(initial.blocks.length + initial.enemies.length < 60);
    if (stage === 1) {
      assert.ok(initial.terrain.some(([, y]) => y > 700));
      assert.ok(initial.blocks.some(block => block.mechanism === 'reef'));
    }
    if (stage === 2) assert.ok(initial.blocks.some(block => block.editorId === 'mast'));
    const origin = initial.jellies.map(jelly => ({ x: jelly.x, y: jelly.y }));
    for (let frame = 0; frame < 120; frame++) game.update(1 / 60);
    const snapshot = JSON.parse(JSON.stringify(game.coop.snapshot()));
    assert.ok(snapshot.enemies.every(enemy => !enemy.dead), `co-op ${stage + 1} stays intact before firing`);
    assert.ok(snapshot.blocks.filter(block => block.material === 'tnt').every(block => !block.dead));
    assert.ok(snapshot.jellies.some((jelly, i) => Math.hypot(jelly.x - origin[i].x, jelly.y - origin[i].y) > 5));
    for (const jelly of snapshot.jellies) {
      assert.ok(Math.hypot(jelly.x - jelly.baseX, jelly.y - jelly.baseY) <= jelly.range + 0.01);
    }
    const guest = createGame({ settings: { effects: false } }).game;
    guest.coop.setup(2);
    guest.coop.apply(snapshot);
    assert.equal(JSON.stringify(guest.coop.snapshot().terrain), JSON.stringify(snapshot.terrain));
    assert.equal(JSON.stringify(guest.state().jellies), JSON.stringify(snapshot.jellies));
  }
  assert.equal(terrains.size, 6);
});

test('co-op players take turns and cannot launch another shot during flight', () => {
  const { game } = createGame({ settings: { effects: false } });
  game.coop.setup();
  const left = game.coop.anchor(1), right = game.coop.anchor(2);
  game.coop.action(2, { type: 'down', ...right });
  game.coop.action(2, { type: 'up', x: right.x + 100, y: right.y + 35 });
  assert.equal(game.state().flyingDolphins.length, 0);
  game.coop.action(1, { type: 'down', ...left });
  game.coop.action(1, { type: 'up', x: left.x - 100, y: left.y + 35 });
  game.coop.action(2, { type: 'down', ...right });
  game.coop.action(2, { type: 'up', x: right.x + 100, y: right.y + 35 });
  assert.equal(game.state().flyingDolphins.length, 1);
  assert.ok(game.state().flyingDolphins[0].vx > 0);
  for (let i = 0; i < 400 && game.coop.state().session.busy; i++) game.update(1 / 60);
  assert.equal(game.coop.state().session.turn, 2);
  game.coop.action(1, { type: 'down', ...left });
  game.coop.action(1, { type: 'up', x: left.x - 100, y: left.y + 35 });
  assert.equal(game.state().flyingDolphins.length, 0);
  game.coop.action(2, { type: 'down', ...right });
  game.coop.action(2, { type: 'up', x: right.x + 100, y: right.y + 35 });
  assert.equal(game.state().flyingDolphins.length, 1);
  assert.ok(game.state().flyingDolphins[0].vx < 0);
  const snapshot = JSON.parse(JSON.stringify(game.coop.snapshot()));
  const guest = createGame({ settings: { effects: false } }).game;
  guest.coop.setup(2);
  guest.coop.apply(snapshot);
  assert.equal(guest.coop.state().session.stage, 0);
  assert.equal(JSON.stringify(guest.state().enemies), JSON.stringify(snapshot.enemies));
  assert.equal(JSON.stringify(guest.state().flyingDolphins), JSON.stringify(snapshot.flyingDolphins));
});

test('co-op guest simulates shots locally through delayed snapshots and reconciles at turn end', () => {
  const host = createGame({ settings: { effects: false } }).game;
  const guest = createGame({ settings: { effects: false } }).game;
  host.coop.setup(1); guest.coop.setup(2);
  const copy = () => JSON.parse(JSON.stringify(host.coop.snapshot()));
  guest.coop.apply(copy());
  const anchor = host.coop.anchor(1);
  host.coop.action(1, { type: 'down', ...anchor });
  host.coop.action(1, { type: 'up', x: anchor.x - 100, y: anchor.y + 35 });
  const first = copy();
  guest.coop.apply(first);
  const positions = [];
  for (let i = 0; i < 30; i++) {
    host.update(1 / 60); guest.update(1 / 60);
    if (i % 7 === 0) guest.coop.apply(first);
    positions.push(guest.state().flyingDolphins[0].x);
  }
  assert.ok(positions.every((x, i) => !i || x > positions[i - 1]),
    'guest flight advances each frame despite duplicate or delayed snapshots');
  for (let i = 0; i < 400 && host.coop.state().session.busy; i++) host.update(1 / 60);
  guest.coop.apply(copy());
  assert.equal(guest.coop.state().session.turn, 2);
  assert.equal(JSON.stringify(guest.state().enemies), JSON.stringify(host.state().enemies));
  assert.equal(guest.state().flyingDolphins.length, 0);
});

function coopNetwork(fetch) {
  const timers = new Map();
  let key = 0;
  return {
    runtime: {
      fetch, performance: { now: () => 0 },
      setTimeout: (callback, delay) => (timers.set(++key, { callback, delay }), key),
      clearTimeout: id => timers.delete(id)
    },
    delays: () => Array.from(timers.values(), job => job.delay),
    poll() {
      assert.equal(timers.size, 1);
      const [id, job] = timers.entries().next().value;
      timers.delete(id);
      return job.callback();
    }
  };
}

const coopHttp = (body, status = 200) => ({
  status, ok: status >= 200 && status < 300,
  text: async () => typeof body === 'string' ? body : JSON.stringify(body)
});
const copySnapshot = game => JSON.parse(JSON.stringify(game.coop.snapshot()));

test('guest retransmits the same release until the host acknowledges even a rejected shot', async () => {
  const host = createGame().game;
  host.coop.setup();
  host.coop.state().session.turn = 2;
  const snapshot = copySnapshot(host);
  const attempts = [];
  const network = coopNetwork(async (_, request) => {
    attempts.push(JSON.parse(request.body).actions);
    if (attempts.length === 1) throw new Error('lost response');
    return coopHttp({ peer: true, ack: attempts.length === 2 ? 0 : 2, snapshot });
  });
  const { game: guest } = createGame(null, '', network.runtime);
  guest.coop.setup(2);
  guest.coop.apply(snapshot);
  const anchor = guest.coop.anchor(2);
  const release = { x: anchor.x + 100, y: anchor.y + 35 };
  guest.coop.input('down', anchor);
  guest.coop.input('up', release);
  const session = guest.coop.state().session;

  await guest.coop.sync();
  assert.equal(session.pendingShot.id, 2);
  assert.deepEqual(network.delays(), [500]);
  await network.poll();
  assert.equal(session.pendingShot.id, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  await network.poll();
  assert.deepEqual(attempts[2], attempts[0]);
  assert.equal(session.pendingShot, null);
  assert.equal(session.actions.length, 0);
  guest.coop.input('down', anchor);
  assert.equal(session.actions[0].id, 3);
});

test('host deduplicates deliveries and ignores an old release on the next stage or guest', async () => {
  let reply;
  const acks = [];
  const network = coopNetwork(async (_, request) => {
    acks.push(JSON.parse(request.body).ack);
    return coopHttp(reply);
  });
  const { game } = createGame(null, '', network.runtime);
  game.coop.setup();
  const session = game.coop.state().session;
  session.turn = 2;
  const anchor = game.coop.anchor(2);
  const down = { id: 1, type: 'down', epoch: 1, shotId: 0, ...anchor };
  const release = { ...down, id: 2, type: 'up', x: anchor.x + 100, y: anchor.y + 35 };
  reply = { peer: true, guestGeneration: 1, actions: [down] };
  await game.coop.sync();
  assert.ok(session.aims[2]);
  reply.actions = [down, release];
  await network.poll();
  assert.equal(session.shotId, 1);
  await network.poll();
  assert.equal(session.shotId, 1);
  assert.deepEqual(acks, [0, 1, 2]);

  game.coop.next(1);
  session.turn = 2;
  reply.actions = [{ ...release, id: 3 }];
  await network.poll();
  assert.equal(session.ack, 3);
  assert.equal(session.shotId, 0);
  const currentDown = { ...down, epoch: session.epoch, ...game.coop.anchor(2) };
  reply = { peer: true, guestGeneration: 2, actions: [currentDown] };
  await network.poll();
  assert.equal(session.ack, 1);
  assert.ok(session.aims[2]);
  reply = { peer: true, guestGeneration: 1, actions: [{ ...release, epoch: session.epoch }] };
  await network.poll();
  assert.equal(session.shotId, 0);
});

test('a stage change frees guest input without abandoning unacknowledged IDs', async () => {
  const host = createGame().game;
  host.coop.setup();
  host.coop.state().session.turn = 2;
  let snapshot = copySnapshot(host);
  const network = coopNetwork(async () => coopHttp({ peer: true, ack: 0, snapshot }));
  const { game: guest } = createGame(null, '', network.runtime);
  guest.coop.setup(2);
  guest.coop.apply(snapshot);
  const anchor = guest.coop.anchor(2);
  guest.coop.input('down', anchor);
  guest.coop.input('up', { x: anchor.x + 110, y: anchor.y });
  await guest.coop.sync();
  assert.ok(guest.coop.state().session.pendingShot);
  host.coop.next(1);
  host.coop.state().session.turn = 2;
  snapshot = copySnapshot(host);
  await network.poll();
  assert.equal(guest.coop.state().session.pendingShot, null);
  guest.coop.input('down', guest.coop.anchor(2));
  assert.deepEqual(Array.from(guest.coop.state().session.actions, ({ id, epoch }) => [id, epoch]),
    [[1, 1], [2, 1], [3, 2]]);
});

test('co-op scales back transient retries and returns terminal HTTP errors to the lobby', async () => {
  const statusCodes = [429, 503, 200, 503, 403];
  const network = coopNetwork(async () => {
    const status = statusCodes.shift();
    return coopHttp(status === 200 ? { peer: false, guestGeneration: 0, actions: [] } : '<html>proxy error</html>',
      status);
  });
  const { game, document } = createGame(null, '', network.runtime);
  game.coop.setup();
  await game.coop.sync();
  assert.deepEqual(network.delays(), [500]);
  await network.poll();
  assert.deepEqual(network.delays(), [1000]);
  await network.poll();
  assert.deepEqual(network.delays(), [100]);
  await network.poll();
  assert.deepEqual(network.delays(), [500]);
  await network.poll();
  assert.equal(game.coop.state().session, null);
  assert.equal(game.coop.state().phase, 'title');
  assert.deepEqual(network.delays(), []);
  assert.equal(document.getElementById('coop-lobby').classList.contains('hidden'), false);
  assert.match(document.getElementById('coop-lobby-status').textContent, /403/);

  const expired = coopNetwork(async () => coopHttp({ error: '방이 없습니다.' }, 404));
  const guest = createGame(null, '', expired.runtime);
  guest.game.coop.setup(2);
  await guest.game.coop.sync();
  assert.equal(guest.game.coop.state().session, null);
  assert.deepEqual(expired.delays(), []);
  assert.match(guest.document.getElementById('coop-lobby-status').textContent, /방이 없습니다/);
});

test('guest verifies nested snapshot geometry and collection bounds before replacing game state', () => {
  const host = createGame().game, guest = createGame().game;
  host.coop.setup(1, 2);
  guest.coop.setup(2);
  const snapshot = copySnapshot(host);
  guest.coop.apply(snapshot);
  for (const change of [
    bad => { bad.blocks[0].w = -1; },
    bad => { bad.terrain[1] = bad.terrain[0]; },
    bad => { bad.aims[2] = { x: 0 }; },
    bad => { bad.enemies = Array.from({ length: 21 }, () => bad.enemies[0]); }
  ]) {
    const bad = copySnapshot(host);
    change(bad);
    assert.throws(() => guest.coop.apply(bad), /게임 상태가 올바르지 않습니다/);
  }
  assert.equal(JSON.stringify(guest.coop.snapshot()), JSON.stringify(snapshot));
});

test('co-op stages can be cleared with repeated shots from both sides', () => {
  const { game } = createGame({ settings: { effects: false } });
  for (let stage = 0; stage < 6; stage++) {
    game.coop.setup(1, stage);
    for (let shot = 0; shot < 160 && game.coop.state().phase === 'coop'; shot++) {
      const height = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90][Math.floor(shot / 2) % 10];
      const pull = [110, 90, 75, 120][Math.floor(shot / 20) % 4];
      const player = game.coop.state().session.turn;
      const anchor = game.coop.anchor(player);
      const x = anchor.x + (player === 1 ? -pull : pull);
      game.coop.action(player, { type: 'down', ...anchor });
      game.coop.action(player, { type: 'up', x, y: anchor.y + height });
      assert.ok(game.coop.validate(game.coop.snapshot()), 'the active shot is wire-compatible');
      for (let frame = 0; frame < 400 && game.coop.state().session.busy; frame++) game.update(1 / 60);
      for (let frame = 0; frame < 65 && game.coop.state().phase === 'coop' &&
        game.state().enemies.every(enemy => enemy.dead); frame++) game.update(1 / 60);
    }
    assert.equal(game.coop.state().phase, 'coop-won',
      `co-op stage ${stage + 1} still has ${JSON.stringify(game.state().enemies.filter(enemy => !enemy.dead).map(({ x, y, hp, editorId }) => ({ x, y, hp, editorId })))}`);
  }
});

test('co-op pauses without a peer and shares victory and the next stage', () => {
  const { game } = createGame({ settings: { effects: false } });
  game.coop.setup();
  const session = game.coop.state().session;
  const anchor = game.coop.anchor(1);
  session.peer = false;
  game.coop.action(1, { type: 'down', ...anchor });
  game.coop.action(1, { type: 'up', x: anchor.x - 100, y: anchor.y + 35 });
  assert.equal(game.state().flyingDolphins.length, 0);
  session.peer = true;
  game.state().enemies.forEach(enemy => { enemy.dead = true; });
  for (let frame = 0; frame < 70; frame++) game.update(1 / 60);
  assert.equal(game.coop.state().phase, 'coop-won');
  const guest = createGame({ settings: { effects: false } }).game;
  guest.coop.setup(2);
  guest.coop.apply(JSON.parse(JSON.stringify(game.coop.snapshot())));
  guest.coop.updateStatus();
  assert.equal(guest.coop.state().phase, 'coop-won');
  game.coop.next(1);
  guest.coop.apply(JSON.parse(JSON.stringify(game.coop.snapshot())));
  assert.equal(guest.coop.state().session.stage, 1);
  assert.equal(guest.coop.state().phase, 'coop');
  assert.equal(guest.state().enemies.length, 6);
});

test('a co-op target rolling off the left edge no longer blocks victory', () => {
  const { game } = createGame({ settings: { effects: false } });
  game.coop.setup();
  for (let frame = 0; frame < 30; frame++) game.update(1 / 60);
  const [target, ...others] = game.state().enemies;
  others.forEach(enemy => { enemy.dead = true; });
  target.x = -target.r + 1; target.y = game.getTerrainY(0) - target.r;
  target.vx = -120; target.vy = 0; target.sleeping = false;
  for (let frame = 0; frame < 100; frame++) game.update(1 / 60);
  assert.equal(target.dead, true);
  assert.equal(game.coop.state().phase, 'coop-won');
});

test('co-op clears targets completely outside either side of the playable world', () => {
  for (const side of ['left', 'right']) {
    const { game, document } = createGame({ settings: { effects: false } });
    game.coop.setup();
    const enemies = game.state().enemies;
    enemies.slice(1).forEach(enemy => { enemy.dead = true; });
    const target = enemies[0];
    target.x = side === 'left' ? -target.r - 1 : game.state().worldWidth + target.r + 1;
    target.y = 400;
    target.vx = 0; target.vy = 0; target.sleeping = true;
    for (let frame = 0; frame < 70; frame++) game.update(1 / 60);
    assert.equal(target.dead, true, `${side} target is removed`);
    assert.equal(game.coop.state().phase, 'coop-won');
    assert.equal(document.getElementById('btn-coop-next').classList.contains('hidden'), false);

    const { game: guest, document: guestDocument } = createGame({ settings: { effects: false } });
    guest.coop.setup(2);
    guest.coop.apply(JSON.parse(JSON.stringify(game.coop.snapshot())));
    guest.coop.updateStatus();
    assert.equal(guest.coop.state().phase, 'coop-won');
    guest.update(1 / 60);
    assert.equal(guest.state().enemies[0].dead, true);
    assert.equal(guestDocument.getElementById('btn-coop-next').classList.contains('hidden'), false);
  }
});

test('co-op retains targets that are still partly inside the playable world', () => {
  for (const side of ['left', 'right']) {
    const { game } = createGame({ settings: { effects: false } });
    game.coop.setup();
    const target = game.state().enemies[0];
    target.x = side === 'left' ? -target.r + 1 : game.state().worldWidth + target.r - 1;
    target.y = 300; target.sleeping = true;
    game.update(1 / 60);
    assert.equal(target.dead, false, `${side} target remains visible`);
  }
});

test('all twenty stages have independent target areas and valid initial placements', () => {
  const { game } = createGame({ settings: { effects: false } });
  assert.equal(game.names.length, 20);
  assert.equal(new Set(game.names).size, 20);
  assert.equal(game.tips.length, 20);
  for (const loop of [1, 2]) {
    for (let i = 0; i < 20; i++) {
      const stage = game.buildStage(i, loop);
      assert.ok(stage.enemies.some(e => e.x < 800), `stage ${i + 1} has near targets`);
      assert.ok(stage.enemies.some(e => e.x > 1550), `stage ${i + 1} has far targets`);
      assert.ok(stage.meta.star3 > stage.meta.star2);
      const bodies = [...stage.blocks, ...stage.enemies, ...stage.boulders, ...stage.clams];
      for (let a = 0; a < bodies.length; a++) {
        const x = bodies[a], ground = game.collideTerrain(x);
        assert.ok(!ground || ground.contacts.every(c => c.pen <= 2), `stage ${i + 1} terrain overlap`);
        for (let b = a + 1; b < bodies.length; b++) {
          const y = bodies[b];
          const hit = x.shape === 'circle' && y.shape === 'circle'
            ? game.collideCircleCircle(x, y)
            : x.shape === 'circle' ? game.collideCircleBox(x, y, false)
              : y.shape === 'circle' ? game.collideCircleBox(y, x, true)
                : game.collideBoxBox(x, y);
          assert.ok(!hit || hit.contacts.every(c => c.pen <= 1), `stage ${i + 1} body overlap`);
        }
      }
    }
  }
});

test('boss areas have valid initial placements in both loops', () => {
  const { game } = createGame({ settings: { effects: false } });
  for (const loop of [1, 2]) {
    for (const i of [9, 19]) {
      const stage = game.buildStage(i, loop, 1);
      const bodies = [...stage.blocks, ...stage.enemies, ...stage.boulders, ...stage.clams];
      for (let a = 0; a < bodies.length; a++) {
        const x = bodies[a], ground = game.collideTerrain(x);
        assert.ok(!ground || ground.contacts.every(c => c.pen <= 2), `stage ${i + 1} boss terrain overlap`);
        for (let b = a + 1; b < bodies.length; b++) {
          const y = bodies[b];
          const hit = x.shape === 'circle' && y.shape === 'circle'
            ? game.collideCircleCircle(x, y)
            : x.shape === 'circle' ? game.collideCircleBox(x, y, false)
              : y.shape === 'circle' ? game.collideCircleBox(y, x, true)
                : game.collideBoxBox(x, y);
          assert.ok(!hit || hit.contacts.every(c => c.pen <= 1), `stage ${i + 1} boss body overlap`);
        }
      }
    }
  }
});

test('stage intro shows the whole long course before zooming to the launcher', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  game.loadStage(0, 1, true);
  let state = game.state();
  assert.equal(state.worldWidth, 4200 / 2);
  assert.ok(state.viewW / state.camZoom >= state.worldWidth);
  for (let frame = 0; frame < 60; frame++) game.update(1 / 60);
  assert.equal(game.state().introActive, true);
  assert.ok(game.state().viewW / game.state().camZoom >= game.state().worldWidth);
  for (let frame = 0; frame < 120; frame++) game.update(1 / 60);
  state = game.state();
  assert.equal(state.introActive, false);
  assert.equal(state.camZoom, state.gameCamZoom);
  assert.equal(state.camX, 0);
  assert.equal(state.enemies.find(e => e.enemyType === 'puffer').r, 19);
  game.launchLoadedDolphin(-110, 40);
  assert.equal(game.state().flyingDolphins.at(-1).r, 21 / 2);

  game.loadStage(0, 1, true);
  document.getElementById('game-canvas').emit('pointerdown', { clientX: 100, clientY: 100, pointerId: 1 });
  assert.equal(game.state().introActive, false);
  assert.equal(game.state().camZoom, game.state().gameCamZoom);
});

test('moving jellyfish stay within their marked single-axis ranges and bounce dolphins', () => {
  const { game } = createGame({ settings: { effects: false } });
  for (const [index, axis] of [[3, 'x'], [9, 'y'], [17, 'x']]) {
    game.loadStage(index, 1, true);
    const j = game.state().jellies[0];
    assert.equal(j.axis, axis);
    let min = Infinity, max = -Infinity;
    for (let frame = 0; frame < 360; frame++) {
      game.update(1 / 60);
      const offset = axis === 'x' ? j.x - j.baseX : j.y - j.baseY;
      assert.ok(Math.abs(offset) <= j.range + 0.001);
      assert.equal(axis === 'x' ? j.y : j.x, axis === 'x' ? j.baseY : j.baseX);
      min = Math.min(min, offset); max = Math.max(max, offset);
    }
    assert.ok(min < -j.range * 0.9 && max > j.range * 0.9);
    game.launchLoadedDolphin(-100, 50);
    const dolphin = game.state().flyingDolphins.find(d => d.isActiveDolphin);
    dolphin.x = j.x; dolphin.y = j.y; dolphin.vx = 0; dolphin.vy = 0;
    game.update(1 / 60);
    assert.ok(j.squash > 0, `stage ${index + 1} jelly collision`);
    assert.ok(Math.hypot(dolphin.vx, dolphin.vy) > 100,
      `stage ${index + 1} bounce: ${dolphin.vx}, ${dolphin.vy}`);
  }
});

test('selected stages have reef platforms, a trench, and curved terrain', () => {
  const { game } = createGame();
  for (const index of [6, 15]) {
    const stage = game.buildStage(index, 1);
    const cloud = stage.blocks.find(b => b.mechanism === 'reef' && b.x > 1100);
    assert.ok(cloud && cloud.isStatic);
    assert.ok(stage.blocks.some(b => !b.isStatic && Math.abs(b.x - cloud.x) < cloud.w / 2 &&
      Math.abs(b.y + b.h / 2 - (cloud.y - cloud.h / 2)) < 0.01));
    assert.ok(stage.enemies.some(e => Math.abs(e.x - cloud.x) < cloud.w / 2 && e.y < cloud.y));
  }
  game.buildStage(6, 1);
  assert.ok(game.getTerrainY(1200) > 900);
  assert.equal(game.collideTerrain({ shape: 'circle', x: 1200, y: 700, r: 20 }), null);
  game.buildStage(2, 1);
  assert.ok(game.getTerrainY(1220) > game.getTerrainY(1110));
  game.buildStage(4, 1);
  assert.ok(game.getTerrainY(1130) < game.getTerrainY(802));
});

test('floating reef targets are reachable by real shots', () => {
  const { game } = createGame({ settings: { effects: false } });
  for (const [index, x] of [[6, 1200], [15, 1240]]) {
    game.loadStage(index, 1, true);
    for (let frame = 0; frame < 30; frame++) game.update(1 / 60);
    const target = game.state().enemies.find(e => Math.abs(e.x - x) < 10 && e.y < 400);
    const initialY = target.y;
    game.launchLoadedDolphin(-98, 75);
    for (let frame = 0; frame < 240; frame++) game.update(1 / 60);
    assert.ok(target.dead || Math.abs(target.y - initialY) > 10 || target.hp < target.maxHp,
      `stage ${index + 1} cloud target unchanged: x=${target.x}, y=${target.y}`);
  }
});

test('stages stay intact at rest and representative shots leave targets in another area', () => {
  const { game } = createGame({ settings: { effects: false } });
  for (let i = 0; i < 20; i++) {
    game.loadStage(i, 1, true);
    for (let frame = 0; frame < 90; frame++) game.update(1 / 30);
    assert.ok(game.state().enemies.every(e => !e.dead), `stage ${i + 1} at rest`);
  }
  for (const i of [0, 9, 19]) {
    for (const pull of [[-123, 12], [-117, 41], [-104, 67], [-90, 85]]) {
      game.loadStage(i, 1, true);
      for (let frame = 0; frame < 18; frame++) game.update(1 / 30);
      game.launchLoadedDolphin(...pull);
      for (let frame = 0; frame < 210; frame++) game.update(1 / 30);
      assert.ok(game.state().enemies.some(e => !e.dead), `stage ${i + 1} after ${pull}`);
    }
  }
});

test('saved progress survives the preview and the loop advances after stage 20', () => {
  const saved = {
    scores: { 0: 12345 }, stars: { 0: 2 },
    run: { stage: 19, loop: 2, upgrades: { power: 2 } },
    maxLoop: 2, tutorialSeen: true, settings: { effects: false }
  };
  const { game, document, localStorage } = createGame(saved);
  assert.equal(JSON.parse(localStorage.getItem('angry_dolphins_save_v2')).run.stage, 19);
  document.getElementById('btn-title-continue').click();
  assert.equal(game.state().currentStage, 19);
  assert.equal(game.state().currentLoop, 2);
  assert.equal(game.state().saveData.loopScores['1:0'], 12345);
  game.loadStage(18, 1);
  game.showResult(true);
  assert.equal(game.state().pendingNextLoop, false);
  game.advanceAfterUpgrade();
  assert.equal(game.state().currentStage, 19);
  game.showResult(true);
  assert.equal(game.state().pendingNextLoop, true);
  game.advanceAfterUpgrade();
  assert.equal(game.state().currentStage, 0);
  assert.equal(game.state().currentLoop, 2);
});

test('a cleared stage explains maxed upgrades before proceeding', () => {
  const upgrades = { power: 10, sling: 6, size: 5, blast: 6, turbo: 5, triple: 3, dive: 5, bonus: 8, extra: 2 };
  const saved = { run: { stage: 0, loop: 6, upgrades }, maxLoop: 6, settings: { effects: false } };
  const { game, document, localStorage } = createGame(saved);
  document.getElementById('btn-title-continue').click();
  game.state().enemies.forEach(enemy => { enemy.dead = true; });
  for (let frame = 0; frame < 600 && game.state().phase !== 'won'; frame++) game.update(1 / 60);
  assert.equal(game.state().phase, 'won');
  document.getElementById('btn-result-next').click();
  assert.equal(game.state().phase, 'upgrade');
  assert.equal(game.state().currentStage, 0);
  assert.equal(document.getElementById('upgrade-overlay').classList.contains('hidden'), false);
  assert.equal(document.getElementById('upgrade-max-message').classList.contains('hidden'), false);
  assert.equal(JSON.parse(localStorage.getItem('angry_dolphins_save_v2')).run.stage, 0);
  document.getElementById('btn-upgrade-max-next').click();
  assert.equal(game.state().phase, 'aim');
  assert.equal(game.state().currentStage, 1);
  assert.equal(game.state().currentLoop, 6);
  assert.equal(JSON.parse(localStorage.getItem('angry_dolphins_save_v2')).run.stage, 1);
  assert.equal(document.getElementById('upgrade-overlay').classList.contains('hidden'), true);
});

test('extreme dolphin rotation does not freeze physics or block progression', () => {
  const upgrades = { power: 10, sling: 6, size: 5, blast: 6, turbo: 5, triple: 3, dive: 5, bonus: 8, extra: 2 };
  for (const angle of [1e20, Infinity, -Infinity, NaN]) {
    const { game, document } = createGame({ run: { stage: 0, loop: 6, upgrades }, settings: { effects: false } });
    document.getElementById('btn-title-continue').click();
    game.launchLoadedDolphin(-100, 40);
    const dolphin = game.state().flyingDolphins[0];
    dolphin.angle = angle;
    game.update(1 / 60);
    assert.ok(Number.isFinite(dolphin.angle));
    game.setPhase('won');
    game.showResult(true);
    document.getElementById('btn-result-next').click();
    document.getElementById('btn-upgrade-max-next').click();
    assert.equal(game.state().currentStage, 1);
    assert.equal(game.state().phase, 'aim');
  }
});

test('maxed upgrades continue to the next loop without resetting them', () => {
  const upgrades = { power: 10, sling: 6, size: 5, blast: 6, turbo: 5, triple: 3, dive: 5, bonus: 8, extra: 2 };
  const { game, document, localStorage } = createGame({ run: { stage: 19, loop: 6, upgrades }, settings: { effects: false } });
  document.getElementById('btn-title-continue').click();
  game.setPhase('won');
  game.showResult(true);
  document.getElementById('btn-result-next').click();
  assert.equal(game.state().phase, 'upgrade');
  assert.equal(document.getElementById('upgrade-loop-banner').classList.contains('hidden'), false);
  document.getElementById('btn-upgrade-max-next').click();
  const saved = JSON.parse(localStorage.getItem('angry_dolphins_save_v2'));
  assert.equal(saved.run.stage, 0);
  assert.equal(saved.run.loop, 7);
  assert.deepEqual(saved.run.upgrades, upgrades);
});

test('the last available upgrade advances from loop 6 stage 1', () => {
  const upgrades = { power: 9, sling: 6, size: 5, blast: 6, turbo: 5, triple: 3, dive: 5, bonus: 8, extra: 2 };
  const { game, document, localStorage } = createGame({ run: { stage: 0, loop: 6, upgrades }, settings: { effects: false } });
  document.getElementById('btn-title-continue').click();
  game.setPhase('won');
  game.showResult(true);
  document.getElementById('btn-result-next').click();
  assert.equal(game.state().phase, 'upgrade');
  const cards = document.getElementById('upgrade-cards').children;
  assert.equal(cards.length, 1);
  cards[0].click();
  const saved = JSON.parse(localStorage.getItem('angry_dolphins_save_v2'));
  assert.equal(saved.run.stage, 1);
  assert.equal(saved.run.loop, 6);
  assert.equal(saved.run.upgrades.power, 10);
  assert.equal(game.state().phase, 'aim');
  assert.equal(document.getElementById('upgrade-overlay').classList.contains('hidden'), true);
});

test('camera follows the current shot through settling and respects manual movement', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  const canvas = document.getElementById('game-canvas');
  game.loadStage(0, 1, true);
  game.launchLoadedDolphin(-117, 41);
  const first = game.state().flyingDolphins[0];
  for (let frame = 0; frame < 35; frame++) game.update(1 / 60);
  assert.ok(game.state().targetCamX > 0, 'camera follows the projectile');
  assert.ok(game.state().camX > 0, 'camera moves towards it');

  game.setPhase('settle');
  first.x = 1900;
  const previousTarget = game.state().targetCamX;
  game.update(1 / 60);
  assert.ok(game.state().targetCamX > previousTarget, 'camera follows during settling');

  canvas.emit('wheel', { deltaX: 0, deltaY: -120, preventDefault() {} });
  const manualTarget = game.state().targetCamX;
  assert.equal(game.state().followDolphin, false);
  game.update(1 / 60);
  assert.equal(game.state().targetCamX, manualTarget, 'manual wheel movement is retained');

  game.finishTurn();
  game.launchLoadedDolphin(-110, 57);
  const second = game.state().flyingDolphins.at(-1);
  assert.equal(first.isActiveDolphin, false);
  assert.equal(second.isActiveDolphin, true);
  assert.equal(game.state().followDolphin, true, 'the next shot resumes tracking');

  document.getElementById('btn-ability').click();
  assert.equal(second.abilityUsed, true);
  assert.equal(game.state().followDolphin, true, 'using an ability keeps tracking');
  canvas.emit('pointerdown', { clientX: 600, clientY: 400, pointerId: 1 });
  canvas.emit('pointermove', { clientX: 550, clientY: 400, pointerId: 1 });
  canvas.emit('pointerup', { pointerId: 1 });
  const draggedTarget = game.state().targetCamX;
  assert.equal(game.state().followDolphin, false);
  game.update(1 / 60);
  assert.equal(game.state().targetCamX, draggedTarget, 'manual drag is retained');

  game.finishTurn();
  game.launchLoadedDolphin(-110, 57);
  document.getElementById('btn-cam').click();
  const buttonTarget = game.state().targetCamX;
  game.update(1 / 60);
  assert.equal(game.state().followDolphin, false);
  assert.equal(game.state().targetCamX, buttonTarget, 'camera button is retained');
});

test('pinching zooms around the midpoint without firing or activating an ability', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  const canvas = document.getElementById('game-canvas');
  const touch = (type, id, x, y) => canvas.emit(type, {
    type, pointerType: 'touch', pointerId: id, clientX: x, clientY: y
  });
  game.loadStage(0, 1, true);
  for (let frame = 0; frame < 180; frame++) game.update(1 / 60);
  const s = game.state();
  const sx = (s.loadedDolphin.x - s.camX) * s.camZoom;
  const sy = s.loadedDolphin.y * s.camZoom + game.getRenderOffsetY();
  touch('pointerdown', 1, sx, sy);
  touch('pointermove', 1, sx - 40, sy + 30);
  touch('pointerdown', 2, sx + 200, sy);
  const anchor = game.screenToWorld(sx + 80, sy + 15);
  const beforeZoom = game.state().camZoom;
  touch('pointermove', 2, sx + 360, sy);
  const midpoint = { x: sx + 160, y: sy + 15 };
  const after = game.screenToWorld(midpoint.x, midpoint.y);
  assert.ok(game.state().camZoom > beforeZoom);
  assert.ok(Math.abs(after.x - anchor.x) < 0.01);
  assert.ok(Math.abs(after.y - anchor.y) < 0.01);
  assert.equal(game.state().shotsUsed, 0);
  assert.equal(game.state().loadedDolphin.x, 240);
  touch('pointerup', 2, sx + 360, sy);
  touch('pointerup', 1, sx - 40, sy + 30);
  assert.equal(game.state().shotsUsed, 0);

  const zoom = game.state().camZoom;
  game.resize();
  assert.equal(game.state().camZoom, zoom, 'resize preserves the selected zoom');
  game.launchLoadedDolphin(-110, 40);
  const dolphin = game.state().flyingDolphins.at(-1);
  touch('pointerdown', 3, 500, 300);
  touch('pointerdown', 4, 700, 300);
  touch('pointermove', 4, 520, 300);
  assert.ok(game.state().camZoom < zoom);
  touch('pointerup', 4, 520, 300);
  touch('pointerup', 3, 500, 300);
  assert.equal(dolphin.abilityUsed, false);
  assert.equal(game.state().followDolphin, false);

  touch('pointerdown', 5, 600, 300);
  touch('pointerup', 5, 600, 300);
  assert.equal(dolphin.abilityUsed, true, 'a one-finger tap still activates the ability');
  game.finishTurn();
  game.launchLoadedDolphin(-110, 40);
  assert.equal(game.state().followDolphin, true, 'the next shot resumes tracking');
});

test('cancelling an aiming touch restores the dolphin without firing', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  const canvas = document.getElementById('game-canvas');
  game.loadStage(0, 1, true);
  for (let frame = 0; frame < 180; frame++) game.update(1 / 60);
  const s = game.state();
  const x = (s.loadedDolphin.x - s.camX) * s.camZoom;
  const y = s.loadedDolphin.y * s.camZoom + game.getRenderOffsetY();
  for (const [type, dx] of [['pointerdown', 0], ['pointermove', -50], ['pointercancel', -50]]) {
    canvas.emit(type, { type, pointerType: 'touch', pointerId: 1, clientX: x + dx, clientY: y });
  }
  assert.equal(game.state().shotsUsed, 0);
  assert.equal(game.state().loadedDolphin.x, 240);
});

test('choosing a dolphin swaps the loaded one without adding ammunition', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  game.loadStage(0, 1);
  const before = game.state();
  const original = before.loadedDolphin.type;
  const chosen = before.queueDolphins[0];
  const count = before.queueDolphins.length;
  const select = document.getElementById('dolphin-select');
  select.value = '0';
  select.emit('change');
  assert.equal(game.state().loadedDolphin.type, chosen);
  assert.equal(game.state().queueDolphins[0], original);
  assert.equal(game.state().queueDolphins.length, count);
  game.launchLoadedDolphin(-110, 57);
  assert.equal(game.state().flyingDolphins.at(-1).dolphinType, chosen);
});

test('protection and shot-limit objectives fail correctly and practice remains unlimited', () => {
  const { game } = createGame({ settings: { effects: false } });
  game.loadStage(1, 1);
  for (let i = 0; i < 30; i++) game.update(1 / 60);
  game.damageBody(game.state().stageMeta.protectedBlock, 10000);
  game.update(1 / 60);
  assert.equal(game.state().phase, 'lost');
  assert.match(game.state().failureReason, /등대/);

  game.loadStage(5, 1);
  for (let i = 0; i < 6; i++) {
    game.launchLoadedDolphin(-110, 57);
    game.finishTurn();
  }
  assert.equal(game.state().shotsUsed, 6);
  assert.equal(game.state().phase, 'lost');
  assert.match(game.state().failureReason, /횟수/);

  game.loadStage(5, 1, true);
  for (let i = 0; i < 7; i++) {
    game.launchLoadedDolphin(-110, 57);
    game.finishTurn();
  }
  assert.equal(game.state().phase, 'aim');
  assert.equal(game.state().shotsUsed, 7);
});

test('boss levels transition once, grant supplies and require their switch', () => {
  for (const index of [9, 19]) {
    const { game } = createGame({ settings: { effects: false } });
    game.loadStage(index, 1);
    const initial = game.state().queueDolphins.length + 1;
    game.state().enemies.forEach(e => { e.dead = true; });
    for (let i = 0; i < 70; i++) game.update(1 / 60);
    let s = game.state();
    assert.equal(s.waveIndex, 1);
    assert.equal(s.phase, 'aim');
    assert.equal(s.queueDolphins.length + 1, initial + 2);
    const boss = s.enemies.find(e => e.enemyType === 'boss');
    const control = s.blocks.find(b => b.boss === boss);
    const barrier = s.blocks.find(b => b.mechanism === 'moving');
    assert.ok(boss && control && barrier);
    const originalY = barrier.y;
    const hp = boss.hp;
    game.damageBody(boss, 10000);
    assert.equal(boss.hp, hp);
    for (let i = 0; i < 40; i++) game.update(1 / 60);
    assert.notEqual(barrier.y, originalY);
    game.damageBody(control, 10000);
    assert.equal(control.gate.dead, true);
    assert.equal(boss.shielded, false);
    assert.equal(boss.isStatic, false);
    game.damageBody(boss, 10000);
    assert.equal(boss.dead, true);
    game.state().enemies.forEach(e => { e.dead = true; });
    game.finishTurn();
    assert.equal(game.state().phase, 'bonus');
  }
});

for (const stageIndex of [9, 19]) test(`stage ${stageIndex + 1} boss switch opens through actual shots`, () => {
  const { game, document } = createGame({ settings: { effects: false } });
  game.loadStage(stageIndex, 1);
  game.state().enemies.forEach(e => { e.dead = true; });
  for (let i = 0; i < 70; i++) game.update(1 / 60);
  const boss = game.state().enemies.find(e => e.enemyType === 'boss');
  for (const abilityFrame of [20, 55]) {
    const index = game.state().queueDolphins.indexOf('beluga');
    if (game.state().loadedDolphin.type !== 'beluga' && index >= 0) {
      const select = document.getElementById('dolphin-select');
      select.value = String(index);
      select.emit('change');
    }
    game.launchLoadedDolphin(-117, 41);
    for (let frame = 0; frame < 600; frame++) {
      if (frame === abilityFrame) game.activateDolphinAbility();
      game.update(1 / 60);
      if (['aim', 'won', 'lost'].includes(game.state().phase)) break;
    }
  }
  assert.equal(boss.shielded, false);
  for (const [type, x, y, abilityFrame] of [
    ['turbo', -117, 41, 58], ['dive', -104, 67, 80],
    ['triple', -110, 57, 55], ['classic', -117, 41, null],
    ['turbo', -110, 57, 65], ['classic', -104, 67, null]
  ]) {
    if (game.state().phase !== 'aim') break;
    const index = game.state().queueDolphins.indexOf(type);
    if (game.state().loadedDolphin.type !== type && index >= 0) {
      const select = document.getElementById('dolphin-select');
      select.value = String(index);
      select.emit('change');
    }
    game.launchLoadedDolphin(x, y);
    for (let frame = 0; frame < 600; frame++) {
      if (frame === abilityFrame) game.activateDolphinAbility();
      game.update(1 / 60);
      if (['aim', 'won', 'lost'].includes(game.state().phase)) break;
    }
  }
  assert.equal(game.state().phase, 'won', JSON.stringify(game.state().enemies.map(e => ({
    type: e.enemyType, x: Math.round(e.x), hp: Math.round(e.hp), dead: e.dead
  }))));
});

test('previous shot path contains actual positions and score upgrades do not inflate stars', () => {
  const saved = { settings: { effects: false }, run: { stage: 0, loop: 1, upgrades: { bonus: 2 } } };
  const { game } = createGame(saved);
  game.loadStage(0, 1);
  game.launchLoadedDolphin(-110, 57);
  let s = game.state();
  const shot = s.flyingDolphins.at(-1);
  assert.equal(s.lastGhostArc.length, 1);
  assert.equal(s.lastGhostArc[0].x, shot.x);
  for (let i = 0; i < 15; i++) game.update(1 / 60);
  s = game.state();
  assert.ok(s.lastGhostArc.length > 1);
  assert.equal(s.lastGhostArc.at(-1).x, shot.x);
  assert.equal(s.lastGhostArc.at(-1).y, shot.y);
  game.setScore(game.state().stageMeta.star2 * game.getScoreMult());
  game.showResult(true);
  assert.equal(game.state().saveData.loopStars['1:0'], 2);
});

test('stage one can be cleared with the available dolphins', () => {
  const { game } = createGame({ settings: { effects: false } });
  game.loadStage(0, 1);
  for (let i = 0; i < 30; i++) game.update(1 / 60);
  for (const [x, y] of [[-110, -25], [-117, 41], [-104, 67], [-117, 41], [-117, 41]]) {
    if (game.state().phase !== 'aim') break;
    game.launchLoadedDolphin(x, y);
    for (let frame = 0; frame < 600; frame++) {
      game.update(1 / 60);
      if (['aim', 'won', 'lost'].includes(game.state().phase)) break;
    }
  }
  assert.equal(game.state().phase, 'won', JSON.stringify(game.state().enemies.map(e => ({ x: Math.round(e.x), y: Math.round(e.y), hp: Math.round(e.hp), dead: e.dead }))));
  assert.ok(game.state().score > 0);
});

test('limited-shot stage has a playable clearance', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  game.loadStage(5, 1);
  for (let i = 0; i < 30; i++) game.update(1 / 60);
  for (const [x, y, type, abilityFrame] of [
    [-117, 41, 'beluga', 36], [-97, 76, 'turbo', 65],
    [-110, 57, 'dive', 85], [-104, 67, 'triple', 70], [-117, 41, 'classic', null]
  ]) {
    if (game.state().phase !== 'aim') break;
    const index = game.state().queueDolphins.indexOf(type);
    if (game.state().loadedDolphin.type !== type && index >= 0) {
      const select = document.getElementById('dolphin-select');
      select.value = String(index);
      select.emit('change');
    }
    game.launchLoadedDolphin(x, y);
    for (let frame = 0; frame < 600; frame++) {
      if (frame === abilityFrame) game.activateDolphinAbility();
      game.update(1 / 60);
      if (['aim', 'won', 'lost'].includes(game.state().phase)) break;
    }
  }
  assert.equal(game.state().phase, 'won', JSON.stringify(game.state().enemies.map(e => ({ x: Math.round(e.x), y: Math.round(e.y), hp: Math.round(e.hp), dead: e.dead }))));
  assert.ok(game.state().shotsUsed <= 5);
});

test('protection stage has a playable clearance', () => {
  const { game, document } = createGame({ settings: { effects: false } });
  game.loadStage(1, 1);
  for (let i = 0; i < 30; i++) game.update(1 / 60);
  for (const [x, y, type, abilityFrame] of [
    [-123, 12, 'triple', null], [-104, 67, 'beluga', 90],
    [-117, 41, 'turbo', 60], [-110, 20, 'classic', null], [-104, 67, 'classic', null],
    [-117, 41, 'triple', 65]
  ]) {
    if (game.state().phase !== 'aim') break;
    const index = game.state().queueDolphins.indexOf(type);
    if (game.state().loadedDolphin.type !== type && index >= 0) {
      const select = document.getElementById('dolphin-select');
      select.value = String(index);
      select.emit('change');
    }
    game.launchLoadedDolphin(x, y);
    for (let frame = 0; frame < 600; frame++) {
      if (frame === abilityFrame) game.activateDolphinAbility();
      game.update(1 / 60);
      if (['aim', 'won', 'lost'].includes(game.state().phase)) break;
    }
  }
  assert.equal(game.state().phase, 'won', JSON.stringify({
    reason: game.state().failureReason,
    enemies: game.state().enemies.map(e => ({ x: Math.round(e.x), hp: Math.round(e.hp), dead: e.dead }))
  }));
  assert.equal(game.state().stageMeta.protectedBlock.dead, false);
});
