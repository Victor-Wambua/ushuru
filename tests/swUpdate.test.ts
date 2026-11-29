import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  watchForUpdate,
  type UpdateWatchTarget,
  type VisibilitySource,
} from '../web/src/lib/swUpdate.ts';

function fakes(controller: object | null) {
  let onChange: (() => void) | null = null;
  const container: UpdateWatchTarget = {
    controller: controller as ServiceWorker | null,
    addEventListener: (_t, l) => {
      onChange = l;
    },
  };
  let onVisible: (() => void) | null = null;
  const doc: VisibilitySource = {
    visibilityState: 'visible',
    addEventListener: (_t, l) => {
      onVisible = l;
    },
  };
  let checks = 0;
  const registration = {
    update: async () => {
      checks += 1;
    },
  };
  return {
    container,
    doc,
    registration,
    fire: () => onChange?.(),
    show: () => onVisible?.(),
    checks: () => checks,
  };
}

describe('the "new version is ready" bar', () => {
  it('is not shown on a first visit, when the first worker takes control', () => {
    const f = fakes(null);
    let shown = 0;
    watchForUpdate(f.container, f.registration, () => (shown += 1), f.doc);
    f.fire();
    assert.equal(shown, 0);
  });

  it('is shown once when a new worker replaces the one that controlled the page', () => {
    const f = fakes({});
    let shown = 0;
    watchForUpdate(f.container, f.registration, () => (shown += 1), f.doc);
    f.fire();
    f.fire();
    assert.equal(shown, 1);
  });

  it('asks the browser to look for a new worker whenever the tab becomes visible again', () => {
    const f = fakes({});
    watchForUpdate(f.container, f.registration, () => undefined, f.doc);
    f.show();
    assert.equal(f.checks(), 1);
    f.doc.visibilityState = 'hidden';
    f.show();
    assert.equal(f.checks(), 1);
  });
});
