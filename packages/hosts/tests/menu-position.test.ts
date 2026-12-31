import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { positionMenu } from '../../ui/components/positionMenu.js';

// Exercise the real capture listeners with scrollport geometry in the Node runner.
const viewport = Object.assign(new EventTarget(), { innerWidth: 360, innerHeight: 600 });
const doc = new EventTarget();
before(() => {
  Object.assign(globalThis, {
    window: viewport,
    document: doc,
    getComputedStyle: (element: Element) => element,
    ResizeObserver: class { observe() {} disconnect() {} },
  });
});
after(() => {
  for (const name of ['window', 'document', 'getComputedStyle', 'ResizeObserver']) {
    Reflect.deleteProperty(globalThis, name);
  }
});

function rect(left: number, top: number, width = 20, height = 20) {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function openMenu() {
  const board = {
    overflowX: 'auto', overflowY: 'visible', clientLeft: 1, clientWidth: 300,
    getBoundingClientRect: () => rect(20, 80, 302, 490),
  };
  const list = {
    parentElement: board, overflowX: 'visible', overflowY: 'auto', clientTop: 2, clientHeight: 460,
    getBoundingClientRect: () => rect(0, 80, 360, 464),
  };
  const trigger = {
    parentElement: list, bounds: rect(40, 100),
    getBoundingClientRect() { return this.bounds; },
    querySelector: () => null,
  };
  const menu = Object.assign(new EventTarget(), {
    previousElementSibling: trigger, style: { setProperty() {} }, classList: { contains: () => false },
    matches: () => false, contains: () => false, scrollHeight: 150, offsetWidth: 160,
  });
  let dismissals = 0;
  const cleanup = positionMenu(menu as unknown as HTMLDivElement, () => dismissals++);
  assert.ok(cleanup);
  return {
    trigger, cleanup,
    scroll: () => doc.dispatchEvent(new Event('scroll')),
    activate: () => menu.dispatchEvent(new Event('click', { cancelable: true })),
    dismissals: () => dismissals,
  };
}

for (const [scenario, bounds] of [
  ['task above the list but inside the window', rect(40, 62)],
  ['running worker below the list', rect(300, 542)],
  ['task inside a vertically visible column scrolled off the horizontal board', rect(1, 200)],
  ['PR outside the viewport', rect(40, -747)],
] as const) {
  it(`dismisses the menu and blocks stale activation for a ${scenario}`, (t) => {
    const menu = openMenu();
    t.after(menu.cleanup);
    menu.trigger.bounds = rect(2, 63); // One pixel still visible on each axis.
    menu.scroll();
    assert.equal(menu.dismissals(), 0);
    assert.equal(menu.activate(), true);
    menu.trigger.bounds = bounds;
    menu.scroll();
    assert.equal(menu.dismissals(), 1);
    assert.equal(menu.activate(), false);
    menu.trigger.bounds = rect(40, 100);
    menu.scroll();
    assert.equal(menu.activate(), false);
    assert.equal(menu.dismissals(), 1);
  });
}

it('blocks a click before the scroll event is delivered', (t) => {
  const menu = openMenu();
  t.after(menu.cleanup);
  menu.trigger.bounds = rect(300, 1629);
  assert.equal(menu.activate(), false);
  assert.equal(menu.dismissals(), 1);
});
