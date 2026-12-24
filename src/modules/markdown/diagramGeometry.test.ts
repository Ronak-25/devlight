import { centreOn, clampPan, fit, MAX_SCALE, viewportHeight, zoomAt } from './diagramGeometry';

const box = { w: 832, h: 432 };

describe('diagram geometry', () => {
  it('fits a large diagram whole and centred, and does not enlarge a small one', () => {
    expect(fit(box, { w: 1600, h: 400 })).toEqual({ k: 0.5, x: 16, y: 116 });
    expect(fit(box, { w: 100, h: 50 })).toEqual({ k: 1, x: 366, y: 191 });
  });

  it('sizes the viewport from the width, within limits', () => {
    expect(viewportHeight(832, { w: 1600, h: 600 }, 500)).toBe(332);
    expect(viewportHeight(832, { w: 800, h: 5000 }, 500)).toBe(500);
    expect(viewportHeight(832, { w: 100, h: 10 }, 500)).toBe(96);
  });

  it('keeps the point under the cursor in place while zooming', () => {
    const art = { w: 1600, h: 800 };
    const p = fit(box, art);
    const q = zoomAt(p, p.k * 2, 300, 200, box, art);
    expect((300 - q.x) / q.k).toBeCloseTo((300 - p.x) / p.k);
    expect((200 - q.y) / q.k).toBeCloseTo((200 - p.y) / p.k);
  });

  it('limits the scale both ways', () => {
    const art = { w: 1600, h: 800 };
    const p = fit(box, art);
    expect(zoomAt(p, 999, 0, 0, box, art).k).toBe(MAX_SCALE);
    expect(zoomAt(p, 0, 0, 0, box, art).k).toBeCloseTo(p.k / 2);
  });

  it('never lets the diagram leave the viewport', () => {
    const art = { w: 1000, h: 500 };
    expect(clampPan({ k: 1, x: 9999, y: 9999 }, box, art)).toEqual({ k: 1, x: 772, y: 372 });
    expect(clampPan({ k: 1, x: -9999, y: -9999 }, box, art)).toEqual({ k: 1, x: -940, y: -440 });
  });
});

describe('centreOn', () => {
  const box = { w: 800, h: 600 };
  const art = { w: 5000, h: 5000 };

  it('puts a part in the middle at its natural size', () => {
    expect(centreOn({ x: 1000, y: 2000, w: 200, h: 100 }, box, art)).toEqual({ k: 1, x: -700, y: -1750 });
  });

  it('shrinks one that is too wide, and shows the top of one that is too tall', () => {
    expect(centreOn({ x: 0, y: 0, w: 1536, h: 100 }, box, art).k).toBe(0.5);
    expect(centreOn({ x: 1000, y: 2000, w: 200, h: 1400 }, box, art).y).toBe(16 - 2000);
  });
});
