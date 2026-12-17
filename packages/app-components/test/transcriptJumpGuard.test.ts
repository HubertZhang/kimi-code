// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, onMounted, reactive, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { useTranscriptScroll, type TranscriptScroll } from '@moonshot-ai/app-client/composables';
import TranscriptList from '../src/chat/TranscriptList.vue';

const VIEWPORT = 300;
const WIDTH = 600;
const ROW_COUNT = 200;
const DEFAULT_ROW_HEIGHT = 160;

type Size = { block: number; inline: number };

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly observed = new Map<Element, Size | null>();
  constructor(readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(el: Element): void { this.observed.set(el, null); }
  unobserve(el: Element): void { this.observed.delete(el); }
  disconnect(): void { this.observed.clear(); }
}

const rowHeights = new Map<string, number>();
let scroller: HTMLElement;
let rawTop = 0;
let scrollerBump = 0;
let nowMs = 10_000;
let scopeSeq = 0;
let app: App | null = null;
let scroll: TranscriptScroll;
let props: { scope: string; items: string[] };

function list(): HTMLElement | null {
  return scroller.querySelector<HTMLElement>('.transcript-list');
}

function heightOf(el: Element): number {
  const html = el as HTMLElement;
  if (html.classList.contains('transcript-measure')) return 0;
  if (html.classList.contains('transcript-space')) return parseFloat(html.style.height) || 0;
  const key = html.dataset?.rowKey;
  return key === undefined ? 0 : rowHeights.get(key) ?? DEFAULT_ROW_HEIGHT;
}

function listHeight(): number {
  const root = list();
  if (!root) return 0;
  let total = 0;
  for (const child of root.children) total += heightOf(child);
  return total;
}

function offsetInList(el: Element): number {
  let top = 0;
  for (let node = el.previousElementSibling; node; node = node.previousElementSibling) top += heightOf(node);
  return top;
}

function rect(top: number, height: number): DOMRect {
  return { top, bottom: top + height, left: 0, right: WIDTH, width: WIDTH, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
}

function maxTop(): number {
  return Math.max(0, listHeight() - VIEWPORT);
}

function rectOf(el: Element): DOMRect {
  if (el === scroller) return rect(0, VIEWPORT);
  const root = list();
  if (!root || !root.contains(el)) return rect(0, 0);
  if (el === root) return rect(-rawTop, listHeight());
  const child = el.parentElement === root ? el : el.closest<HTMLElement>('[data-row-key]');
  if (!child) return rect(0, 0);
  return rect(-rawTop + offsetInList(child), heightOf(child));
}

function sizeOf(el: Element): Size {
  if (!el.isConnected) return { block: 0, inline: 0 };
  if (el === scroller) return { block: VIEWPORT, inline: WIDTH + scrollerBump };
  return { block: heightOf(el), inline: WIDTH };
}

function flushResize(): void {
  for (let pass = 0; pass < 6; pass++) {
    for (const observer of FakeResizeObserver.instances) {
      const entries: ResizeObserverEntry[] = [];
      for (const [target, last] of observer.observed) {
        const size = sizeOf(target);
        if (last && last.block === size.block && last.inline === size.inline) continue;
        observer.observed.set(target, size);
        entries.push({
          target,
          borderBoxSize: [{ blockSize: size.block, inlineSize: size.inline }],
          contentBoxSize: [{ blockSize: size.block, inlineSize: size.inline }],
          contentRect: { width: size.inline, height: size.block },
        } as unknown as ResizeObserverEntry);
      }
      if (entries.length) observer.callback(entries, observer as unknown as ResizeObserver);
    }
  }
}

let frames: FrameRequestCallback[] = [];

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await nextTick();
    flushResize();
    await nextTick();
    const pending = frames;
    frames = [];
    for (const callback of pending) callback(nowMs);
  }
}

function renderedKeys(): string[] {
  return [...scroller.querySelectorAll<HTMLElement>('[data-row-key]')].map(el => el.dataset.rowKey!);
}

function rowEl(key: string): HTMLElement | null {
  return scroller.querySelector<HTMLElement>(`[data-row-key="${key}"]`);
}

async function userScrollTo(top: number): Promise<void> {
  scroll.onInput(new WheelEvent('wheel', { deltaY: top < rawTop ? -100 : 100 }));
  rawTop = Math.max(0, Math.min(top, maxTop()));
  scroll.onScroll();
  await settle();
}

async function anchorNear(top: number): Promise<number> {
  await userScrollTo(top);
  for (let i = 0; i < 3; i++) {
    nowMs += 20;
    scroll.onInput(new WheelEvent('wheel', { deltaY: i % 2 === 0 ? -60 : 30 }));
    rawTop += i % 2 === 0 ? -60 : 30;
    scroll.onScroll();
    await settle();
  }
  nowMs += 1_000;
  expect(scroll.host.controller.value?.state.mode.kind).toBe('anchored');
  return rawTop;
}

beforeEach(() => {
  FakeResizeObserver.instances = [];
  frames = [];
  rawTop = 0;
  scrollerBump = 0;
  nowMs = 10_000;
  rowHeights.clear();
  const scope = `jump-guard-${++scopeSeq}`;
  props = reactive({ scope, items: Array.from({ length: ROW_COUNT }, (_, i) => `item-${i}`) });
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return rectOf(this);
  });
  scroller = document.createElement('div');
  Object.defineProperties(scroller, {
    clientHeight: { configurable: true, get: () => VIEWPORT },
    clientWidth: { configurable: true, get: () => WIDTH },
    offsetWidth: { configurable: true, get: () => WIDTH },
    scrollHeight: { configurable: true, get: () => Math.max(VIEWPORT, listHeight()) },
    scrollTop: { configurable: true, get: () => rawTop, set: (value: number) => { rawTop = Math.max(0, Math.min(value, maxTop())); } },
  });
  document.body.append(scroller);
  app = createApp(defineComponent({
    setup() {
      scroll = useTranscriptScroll({
        sessionId: () => props.scope,
        controller: { reducedMotion: () => true, supportsScrollEnd: false, fontScale: () => 'medium' },
      });
      onMounted(() => scroll.bindScroller(scroller));
      return () => h('div', { class: 'content-wrap' }, [
        h(TranscriptList<string>, {
          scope: props.scope,
          items: props.items,
          itemKey: (item: string) => item,
          estimate: () => DEFAULT_ROW_HEIGHT,
          kind: (item: string) => item,
        }, { default: ({ item }: { item: string }) => h('div', { class: 'msg' }, item) }),
      ]);
    },
  }));
  app.use(createKimiI18n({ locale: 'en' }));
  const mountPoint = document.createElement('div');
  scroller.append(mountPoint);
  app.mount(mountPoint);
});

afterEach(() => {
  app?.unmount();
  app = null;
  scroller.remove();
  vi.restoreAllMocks();
});

describe('transcript jump guards', () => {
  it('restores the anchored position when scrollTop jumps without any user input', async () => {
    const beforeTop = await anchorNear(24_000);
    const mode = scroll.host.controller.value!.state.mode;
    if (mode.kind !== 'anchored') throw new Error('expected anchored mode');
    const anchorKey = mode.anchor.row;
    expect(rowEl(anchorKey)).not.toBeNull();
    const beforeScreenTop = rowEl(anchorKey)!.getBoundingClientRect().top;
    expect(renderedKeys()).not.toContain('item-1');

    nowMs += 600;
    rawTop = 1_758;
    scroll.onScroll();

    expect(rawTop).toBeGreaterThan(20_000);
    expect(scroll.host.controller.value!.state.mode.kind).toBe('anchored');
    expect(scroll.host.controller.value!.state.mode).toMatchObject({ kind: 'anchored', anchor: { row: anchorKey } });
    await settle();
    expect(Math.abs(rawTop - beforeTop)).toBeLessThan(2);
    expect(Math.abs(rowEl(anchorKey)!.getBoundingClientRect().top - beforeScreenTop)).toBeLessThan(2);
    expect(renderedKeys()).not.toContain('item-1');
  });

  it('keeps large scroll changes right after wheel input', async () => {
    const beforeTop = await anchorNear(24_000);
    nowMs += 600;
    scroll.onInput(new WheelEvent('wheel', { deltaY: -600 }));
    rawTop = beforeTop - 6_000;
    scroll.onScroll();
    await settle();
    expect(rawTop).toBeLessThan(beforeTop - 5_000);
  });

  it('keeps large jumps following keyboard input', async () => {
    await anchorNear(24_000);
    nowMs += 600;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    rawTop = 300;
    scroll.onScroll();
    await settle();
    expect(rawTop).toBeLessThan(1_000);
  });

  it('keeps large jumps while the pointer is held down', async () => {
    await anchorNear(24_000);
    nowMs += 600;
    scroll.onInput(new MouseEvent('pointerdown', { button: 0, bubbles: true }));
    rawTop = 1_500;
    scroll.onScroll();
    await settle();
    expect(rawTop).toBe(1_500);
    scroll.onInput(new MouseEvent('pointerup', { button: 0, bubbles: true }));
  });

  it('keeps the anchor fixed on screen when a deferred spacer resize leaves slots unchanged', async () => {
    const beforeTop = await anchorNear(24_000);
    const mode = scroll.host.controller.value!.state.mode;
    if (mode.kind !== 'anchored') throw new Error('expected anchored mode');
    const anchorKey = mode.anchor.row;
    const anchor = rowEl(anchorKey)!;
    const beforeScreenTop = anchor.getBoundingClientRect().top;
    const keysBefore = renderedKeys();
    const firstRenderedIndex = Math.min(...keysBefore.map(key => Number(key.slice('item-'.length))));
    expect(firstRenderedIndex).toBeGreaterThan(20);

    const spacer = list()!.querySelector<HTMLElement>('.transcript-space')!;
    const spacerBefore = parseFloat(spacer.style.height) || 0;
    const modelBefore = scroll.host.model.top(firstRenderedIndex);
    scroll.host.model.measure('item-5', 5_000);
    const modelAfter = scroll.host.model.top(firstRenderedIndex);
    expect(modelAfter - modelBefore).toBeGreaterThan(4_000);
    expect(spacer.style.height).not.toBe(`${modelAfter}px`);

    scrollerBump = 1;
    await settle();

    expect(renderedKeys()).toEqual(keysBefore);
    expect(rowEl('item-5')).toBeNull();
    expect(parseFloat(spacer.style.height)).toBeCloseTo(spacerBefore + (modelAfter - modelBefore), 0);
    expect(Math.abs(anchor.getBoundingClientRect().top - beforeScreenTop)).toBeLessThan(2);
    expect(Math.abs(rawTop - beforeTop - (modelAfter - modelBefore))).toBeLessThan(20);
  });
});
