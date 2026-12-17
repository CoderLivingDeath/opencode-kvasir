import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createCanvas } from "../rune/opencode-kvasir/canvas.js";
import G from "../rune/opencode-kvasir/canvas-geometry.js";

const init = readFileSync(new URL("../rune/opencode-kvasir/init.js", import.meta.url), "utf8");
assert.match(init, /key: "card-preview:" \+ kanbanPreview\.x \+ ":" \+ kanbanPreview\.y,[\s\S]*?layout: false, enter: "none", exit: "none"/);
assert.match(init, /key: "column-preview:" \+ columnX,[\s\S]*?layout: false, enter: "none", exit: "none"/);

const boxA = { id: "a", type: "rect", x: 0, y: 0, w: 100, h: 80 };
const boxB = { ...boxA, id: "b", x: 300 };
const boxes = new Map([["a", boxA], ["b", boxB]]);
const oldLine = { type: "arrow", from: "a", to: "b" };
assert.deepEqual(G.route(oldLine, boxes), [{ x: 100, y: 40 }, { x: 300, y: 40 }]);
assert.deepEqual(G.route({ ...oldLine, fromSide: "e" }, boxes)[0], { x: 100, y: 40 });
assert.deepEqual(G.route({ ...oldLine, fromSide: "e" }, new Map([["a", boxA], ["b", { ...boxB, x: 300, y: -20 }]]))[0], { x: 100, y: 20 });
boxB.x = 0;
boxB.y = 250;
assert.deepEqual(G.route(oldLine, boxes)[0], { x: 50, y: 80 });
assert.ok(G.inside(boxA, G.route({ ...oldLine, fromSide: "e" }, boxes)[0]));
assert.equal(G.attach(boxes, { x: 49, y: 40 }, 10).side, "auto");
assert.equal(G.attach(boxes, { x: 101, y: 0 }, 10).side, "auto");
assert.deepEqual(G.attach(boxes, { x: 101, y: 23 }, 10), { id: "a", side: "auto" });
assert.deepEqual(G.edge(boxA, "e", { x: 200, y: 15 }), { x: 100, y: 15 });
assert.equal(G.recognize({ type: "pen", points: ["nw", "ne", "se", "sw", "nw"].map(k => G.handle(boxA, k)) }).type, "rect");
assert.deepEqual(G.crossing({ x: 0, y: 50 }, { x: 100, y: 50 }, { x: 50, y: 0 }, { x: 50, y: 100 }), { x: 50, y: 50 });

const rounded = { ...boxA, radius: 25, angle: 37 };
const corner = G.edge(rounded, "ne");
assert.ok(G.inside(rounded, corner));
assert.ok(!G.inside(rounded, G.handle(rounded, "ne")));
assert.ok(G.distance(corner, G.handle(rounded, "ne")) > 8);
const via = [{ x: 20, y: 0 }, { x: 20, y: 80 }];
const polyline = [{ x: 0, y: 0 }, ...via, { x: 120, y: 80 }];
assert.deepEqual(G.onPath(polyline), via[1]);
assert.deepEqual(G.project(polyline, { x: 70, y: 85 }, via), { index: 2, t: 0.75 });
for (const style of ["curve", "elbow", "straight"]) {
    const points = G.route({ ...oldLine, style, bends: via }, boxes);
    assert.ok(via.every(p => points.includes(p)));
    if (style === "elbow") assert.ok(points.every((p,i) => !i || p.x === points[i-1].x || p.y === points[i-1].y));
}
const data = { notes: [{ id: "task1", title: "Live task", isTask: true }], canvases: {} };
const ui = { hex: (color) => color };
for (const type of ["box", "frame", "col", "row", "surface", "text", "spacer", "icon", "field", "image", "rich"]) {
    ui[type] = (props, children) => ({ type, props, children });
}
let opened, motion = false;
const editor = {
    KeyPressed: { Connect(fn) { this.press = fn; } },
    FocusChanged: { Connect(fn) { this.focus = fn; } },
    Text() { return this.text; }, SetText(text) { this.text = text; },
    Selection() { return this.selection; }, Focus() {}, Blur() {}, SelectAll() {},
};
const aiTargets = new Set();
const render = createCanvas({
    toolOverlay: (kind, id) => aiTargets.has(id) ? [ui.box({ key: "ai-test" })] : [],
    lineActivity: id => aiTargets.has(id) ? { fade: 1, phase: 0.5 } : null,
    Images: { FromSvg: svg => svg }, Theme: { Font: name => name, Resolve: color => color.startsWith("#") ? color : "#123456" },
    renderKanban: () => ui.text(data.notes[0].title),
    ui, reduced: () => !motion, toggleFocus() {}, button: (label, click, props) => ({ label, click, props }), surfaceImage: () => 1,
    editor, Dialog: { SelectAsync: async () => "task1" },
    changed: { Fire() {} }, openNote: (id) => { opened = id; }, readOverlay: () => [],
    showStorageError: (error) => { throw error; },
    storage: {
        get: () => data, status: () => ({}), mode: () => "vault",
        saveCanvas(key, revision, items) {
            assert.equal(revision, data.canvases[key]?.revision || 0);
            data.canvases[key] = { revision: revision + 1, items };
        },
    },
});
const draw = () => render(null, 800, 500).children;
function controls(nodes) {
    return nodes.flatMap((n) => Array.isArray(n.children) ? [n, ...controls(n.children)] : [n]);
}
const click = (label) => {
    const button = controls(draw()).find((b) => b.props?.label === label);
    assert.ok(button?.props.onPress, label);
    return button.props.onPress();
};
const input = () => draw().find((item) => item.type === "surface").props;
const items = () => data.canvases["scope:global"].items;
async function drag(x, y, dx = 0, dy = 0, mods = {}) {
    await input().onPointerDown({ x, y, button: "left", ...mods });
    if (dx || dy) input().onPointerMove({ x: x + dx, y: y + dy, ...mods });
    await input().onPointerUp({ x: x + dx, y: y + dy, ...mods });
}
await click("+ Стикер");
const ghost = () => draw().find(n => n.props?.key?.startsWith("canvas-preview:"))?.props;
input().onPointerMove({ x: 400, y: 250 });
assert.equal(ghost().layout, false);
assert.equal(ghost().enter, "none");
assert.equal(ghost().exit, "none");
assert.deepEqual(ghost().pin, { left: 314, top: 180 });
let nextFrame, jobs = 0;
globalThis.task = {
    spawn(fn) { jobs++; fn(); },
    wait() { return new Promise(resolve => { nextFrame = resolve; }); },
};
motion = true;
const pointer = input();
const positions = [];
for (const x of [400, 412, 424, 436, 448, 460]) {
    pointer.onPointerMove({ x, y: 250 });
    if (x === 400) continue;
    nextFrame();
    await Promise.resolve();
    positions.push(ghost().pin.left + 86);
}
assert.equal(jobs, 1);
assert.deepEqual(positions, [404, 412, 424, 436, 448]);
for (const x of [456, 460]) {
    nextFrame();
    await Promise.resolve();
    assert.equal(ghost().pin.left + 86, x);
}
pointer.onPointerMove({ x: 500, y: 300 });
pointer.onPointerMove({ x: 660, y: 250 });
nextFrame();
await Promise.resolve();
assert.equal(ghost().pin.left + 86, 628);
assert.equal(ghost().pin.top + 70, 250);
await pointer.onKeyDown({ key: "Escape" });
nextFrame();
await Promise.resolve();
assert.equal(ghost(), undefined);
motion = false;
delete globalThis.task;
await click("+ Стикер");
await drag(400, 250);
assert.equal(items()[0].text, "Стикер");
input().onPointerDown({ x: 400, y: 250, button: "left" });
input().onPointerMove({ x: 420, y: 250 });
const draggedNode = () => draw().find(n => n.props?.key?.startsWith("canvas-preview:"))?.props;
const firstDrag = draggedNode();
assert.ok(firstDrag);
assert.equal(firstDrag.layout, false);
assert.equal(firstDrag.enter, "none");
assert.equal(firstDrag.exit, "none");
input().onPointerMove({ x: 432, y: 250 });
assert.notEqual(draggedNode().key, firstDrag.key);
input().onPointerUp({ cancelled: true });
await drag(400, 250);
await drag(400, 250);
editor.SetText("Мой текст");
await draw().find(n => n.props.key === "canvas-editor").children[0].props.onSubmit();
assert.equal(items()[0].text, "Мой текст");
await drag(400, 250);
await drag(400, 250);
editor.SetText("Отменить ввод");
editor.KeyPressed.press("Escape");
assert.equal(items()[0].text, "Мой текст");
await drag(400, 250);
await drag(400, 250);
editor.selection = { start: 7, stop: 17 };
const field = draw().find(n => n.props.key === "canvas-editor").children[0];
assert.equal(field.props.variant, "bare");
await field.props.onSubmit();
editor.selection = null;
await click("Подсветка");
await click("Зелёный");
assert.deepEqual(items()[0].marks, [{ start: 4, end: 9, highlight: "#B9E9C8" }]);
await drag(400, 250, 0, 0, { button: "right" });
await click("Оформление");
await click("Граница");
await click("Чёрный");
assert.equal(items()[0].stroke, "#262A34");
const originalX = items()[0].x;
await drag(400, 250, -220, 0);
assert.equal(items()[0].x, originalX - 220);
await click("+ Задача");
await click("Открыть");
assert.equal(opened, "task1");
await click("Стрелка");
await click("Прямая");
assert.ok(controls(draw()).some(node => node.props?.label === "Кривая"));
await drag(180, 250);
await drag(400, 250);
assert.equal(items()[2].from, items()[0].id);
assert.equal(items()[2].to, items()[1].id);
await drag(180, 250);
await click("Убрать");
assert.deepEqual(items().map((n) => n.type), ["task"]);
await click("Отменить");
assert.equal(items().length, 3);
await click("Повторить");
assert.equal(items().length, 1);
input().onScroll({ x: 400, y: 250, dy: Math.log(2) / 0.0015 });
const taskX = items()[0].x;
await drag(400, 250, 50, 0);
assert.equal(items()[0].x, taskX + 25);
await click("Перо");
await drag(180, 180, 20, 10);
assert.equal(items()[1].points.length, 2);
await click("Курсор");
await drag(190, 185);
await click("Убрать");
assert.equal(items().length, 1);
await drag(450, 250);
await click("Убрать");
assert.equal(data.notes.length, 1);
await click("Вписать");
await click("Рамка");
await drag(400, 250);
await click("+ Стикер");
await drag(400, 250);
const before = items().map((n) => n.x);
await drag(190, 120, 70, 0);
assert.deepEqual(items().map((n) => n.x), before.map((x) => x + 70));
await click("Убрать");
assert.deepEqual(items().map((n) => n.type), ["sticky"]);
await drag(470, 250);
await input().onKeyDown({ key: "Delete" });
assert.equal(items().length, 0);
await click("Фигуры");
await click("Прямоугольник");
await drag(100, 100, 120, 80);
assert.equal(items()[0].w, 120);
await drag(220, 121, 120, 0);
assert.equal(items().length, 2);
assert.equal(items()[1].type, "arrow");
assert.equal(items()[1].to, undefined);
assert.deepEqual(items()[1].toPoint, { x: 340, y: 121 });
await input().onKeyDown({ key: "Delete" });
assert.equal(items().length, 1);
await click("Фигуры");
await click("Прямоугольник");
await drag(540, 140);
assert.equal(items().length, 2);
await drag(160, 140);
await drag(240, 140, 300, 0);
assert.equal(items().length, 3);
assert.equal(items()[2].fromSide, "e");
assert.equal(items()[2].to, items()[1].id);
await drag(340, 140, 0, 0, { button: "right" });
await click("Кривая");
assert.equal(items()[2].style, "curve");
assert.ok(controls(draw()).some(node => node.props?.label === "Ступенчатая"));
await input().onKeyDown({ key: "Escape" });
const route = () => G.route(items()[2], new Map(items().map(n => [n.id, n])));
assert.equal(route().length, 33);
const end = route().at(-1);
await drag(end.x, end.y, 540 - end.x, 95 - end.y);
assert.equal(items()[2].toSide, "auto");
await drag(540, 140, 50, 50);
assert.equal(items()[1].y, 140); // Top edge snaps to the first rectangle's center.
const attachedEnd = route().at(-1);
assert.ok(G.inside(items()[1], attachedEnd));
assert.deepEqual(attachedEnd, G.edge(items()[1], "auto", G.center(items()[0])));
await drag(90, 90, 620, 180);
await input().onKeyDown({ key: "g", mod: true });
assert.ok(items()[0].group && items()[0].group === items()[1].group);
await drag(160, 140, 10, 25);
assert.equal(items()[0].x, 110);
assert.equal(items()[1].x, 514);
await input().onKeyDown({ key: "a", mod: true });
await input().onKeyDown({ key: "Delete" });
assert.equal(items().length, 0);
await click("Фигуры");
await click("Круг");
await drag(200, 200);
await drag(270, 270, 20, 20);
assert.equal(items()[0].w, 160);
await drag(210, 210, 300, 0, { alt: true });
assert.equal(items().length, 2);
await drag(510, 210, 0, 0, { button: "right" });
await click("Скрыть");
assert.ok(items()[1].hidden);
await click("Закрыть слои");
await drag(210, 210, 0, 0, { button: "right" });
await click("Заблокировать");
await drag(210, 210, 100, 100);
assert.equal(items()[0].x, 130);
assert.ok(items()[1].hidden);
await input().onKeyDown({ key: "z", mod: true });
await input().onKeyDown({ key: "z", mod: true });
await drag(210, 210);
await input().onKeyDown({ key: "Tab" });
assert.equal(items().filter(n => n.mind && n.type === "arrow").length, 1);
await input().onKeyDown({ key: "Enter" });
assert.equal(items().filter(n => n.mind && n.type === "arrow").length, 2);
await drag(210, 210, 0, 0, { button: "right" });
await click("Свернуть ветку");
assert.ok(!draw().some(n => n.props?.key === "canvas-" + items()[2].id));
await click("Отменить");
await input().onKeyDown({ key: "a", mod: true });
await input().onKeyDown({ key: "Delete" });
assert.equal(items().length, 0);
await click("Стрелка");
await click("Прямая");
await drag(110, 160, 320, 100, { ctrl: true });
assert.deepEqual(items()[0].fromPoint, { x: 110, y: 160 });
assert.deepEqual(items()[0].toPoint, { x: 430, y: 260 });
const pathParts = () => draw().filter(n => n.props?.key?.startsWith("path-")).map(n => n.props);
await drag(650, 400);
const identity = JSON.stringify(["vault", "", "scope:global"]);
const aiLine = () => draw().find(n => n.props.key === "path-" + items()[0].id + "-ai");
assert.ok(!aiLine());
aiTargets.add(identity + ":" + items()[0].id);
assert.equal(aiLine().props.pin.left, 265);
assert.ok(draw().some(n => n.props.key?.endsWith("-beam-1") && n.props.gradient));
aiTargets.clear();
const initialParts = pathParts();
assert.equal(new Set(initialParts.map(p => p.key)).size, 3);
await click("Рамка");
await drag(680, 390, 70, 60);
assert.deepEqual(pathParts(), initialParts);
await click("Убрать");
assert.deepEqual(pathParts(), initialParts);
await drag(270, 210, 10, -60);
assert.deepEqual(items()[0].bends[0], { x: 280, y: 150 });
await drag(355, 205, 10, 25);
await drag(195, 155, -10, -30);
assert.deepEqual(items()[0].bends, [{ x: 185, y: 125 }, { x: 280, y: 150 }, { x: 365, y: 230 }]);
await drag(280, 150);
await drag(280, 150);
assert.deepEqual(items()[0].bends, [{ x: 185, y: 125 }, { x: 365, y: 230 }]);
await click("Строение стрелки");
await click("Ступенчатая");
assert.equal(items()[0].style, "elbow");
assert.equal(items()[0].bends.length, 2);
assert.ok(controls(draw()).some(node => node.props?.label === "Кривая"));
await input().onKeyDown({ key: "Escape" });
await click("Вид стрелки");
const appearanceLabels = controls(draw()).map(node => node.props?.label);
assert.ok(appearanceLabels.includes("Пунктир"));
assert.ok(appearanceLabels.includes("Толщина · 2 px"));
assert.ok(appearanceLabels.includes("Отключить мостики"));
await input().onKeyDown({ key: "Escape" });
await click("Подпись");
editor.SetText("Путь");
await draw().find(n => n.props.key === "canvas-editor").children[0].props.onSubmit();
const mid = G.onPath(G.route(items()[0], boxes));
const label = () => draw().find(n => n.props.key === "path-" + items()[0].id + "-label").props;
const zoomLabelAtMid = factor => input().onScroll({ ...mid, dy: Math.log(factor) / 0.0015 });
zoomLabelAtMid(0.25);
assert.equal(label().scale, 0.25);
assert.equal(label().pin.left + label().w / 2, mid.x);
zoomLabelAtMid(8);
assert.ok(Math.abs(label().scale - 2) < 1e-9);
// At 200% this point is inside the label but outside its unscaled bounds.
await drag(mid.x + 32, mid.y + 16, 2 * (410 - mid.x) - 32, 2 * (250 - mid.y) - 16);
zoomLabelAtMid(0.5);
assert.ok(items()[0].labelAt > 0.85);
assert.equal(items()[0].bends.length, 2);
await click("Начало линии");
await click("Точка");
await click("Поменять наконечники");
assert.equal(items()[0].endTip, "dot");
assert.equal(items()[0].startTip, "arrow");
const originalLine = items()[0];
await click("Вставить фигуру");
await click("Ромб");
const [firstLine, secondLine, inserted] = items();
assert.equal(firstLine.to, inserted.id);
assert.equal(secondLine.from, inserted.id);
assert.equal(secondLine.text, "Путь");
assert.equal(secondLine.endTip, "dot");
assert.equal(firstLine.bends.length + secondLine.bends.length, 2);
assert.equal(inserted.shape, "diamond");
assert.ok(draw().some(n => n.type === "image" && n.props.image.includes("<polygon")));
assert.equal(G.inside(inserted, { x: inserted.x + 1, y: inserted.y + 1 }), false);
await click("Форма");
await click("Ещё фигуры");
await click("Шестиугольник");
assert.equal(items()[2].id, inserted.id);
assert.equal(items()[2].shape, "hexagon");
await click("Размер шрифта");
await click("18");
await click("По вертикали");
await click("Снизу");
assert.equal(items()[2].font, 18);
assert.equal(items()[2].valign, "end");
for (let i = 0; i < 4; i++) await click("Отменить");
assert.deepEqual(items(), [originalLine]);
await input().onKeyDown({ key: "a", mod: true });
await input().onKeyDown({ key: "Delete" });
await click("Мини-карта");
assert.ok(draw().some(n => n.props?.key === "minimap"));
await click("Мини-карта");
await click("Kanban");
await drag(400, 250);
assert.equal(items().length, 1);
assert.ok(items()[0].kanban);
const hasGlow = () => controls(draw()).some(n => n.props?.key === "ai-test");
assert.ok(!hasGlow());
aiTargets.add(identity + ":" + items()[0].id);
assert.ok(hasGlow());
aiTargets.clear();
const boardProps = () => draw().find(n => n.props.key === "canvas-kanban").props;
const boardBefore = boardProps();
input().onScroll({ x: 400, y: 250, dy: Math.log(0.25) / 0.0015 });
const boardAfter = boardProps();
assert.equal(boardAfter.w, boardBefore.w);
assert.equal(boardAfter.h, boardBefore.h);
assert.equal(boardAfter.scale, boardBefore.scale / 4);
assert.equal(boardAfter.pin.left, 400 + (boardBefore.pin.left - 400) / 4);
assert.equal(boardAfter.pin.top, 250 + (boardBefore.pin.top - 250) / 4);
const boardFrame = () => draw().find(n => n.props.key === "canvas-" + items()[0].id).props;
async function resizeBoard(xFactor, yFactor, expectedScale) {
    const { pin, w, h } = boardFrame();
    await drag(pin.left + w, pin.top + h, w * (xFactor - 1), h * (yFactor - 1));
    const frame = boardFrame(), content = boardProps();
    assert.ok(Math.abs(frame.w - (content.w + 20) * content.scale) < 0.001);
    assert.ok(Math.abs(frame.h - (content.h + 46) * content.scale) < 0.001);
    assert.ok(Math.abs(content.scale - boardAfter.scale * expectedScale) < 1e-6);
    return content;
}
await resizeBoard(0.5, 0.5, 0.5);
await resizeBoard(3, 3, 1.5);
const tallBoard = await resizeBoard(0.5, 1, 0.75);
assert.ok(tallBoard.h > boardAfter.h);
const restoredBoard = await resizeBoard(4 / 3, 2 / 3, 1);
const external = data.canvases["scope:global"];
data.canvases["scope:global"] = { revision: external.revision + 1, items: [{ ...items()[0], text: "AI" }] };
assert.equal(boardProps().scale, restoredBoard.scale);
await click("Отменить");
assert.equal(items()[0].text, "Kanban");
data.notes[0].title = "Updated task";
assert.ok(controls(draw()).some(n => n.props === "Updated task"));
await click("Убрать");
assert.equal(data.notes.length, 1);
await click("Mind Flow");
assert.equal(items().filter(n => n.mind && n.type === "arrow").length, 5);
assert.equal(items().filter(n => n.type === "sticky").length, 0);
assert.ok(draw().some(n => n.props?.key === "canvas-tools"));
await input().onKeyDown({ key: "z", mod: true });
assert.equal(items().length, 0);
let now = 5000;
const originalNow = Date.now;
Date.now = () => now;
let zoomJob, frames = 0;
globalThis.task = {
    spawn(fn) { zoomJob = fn(); },
    async wait() { now += 16; frames++; },
};
motion = true;
const zoomLabel = () => draw().find((node) => node.props.key === "canvas-zoom").children.find((node) => node.props.key === "canvas-scale").label;
const beforeZoom = zoomLabel();
await click("Увеличить");
await zoomJob;
assert.ok(frames > 3 && frames < 24);
assert.notEqual(zoomLabel(), beforeZoom);
assert.equal(draw().filter(n => n.props.key === "canvas-input").length, 1);
Date.now = originalNow;
delete globalThis.task;
console.log("canvas interactions: ok");
