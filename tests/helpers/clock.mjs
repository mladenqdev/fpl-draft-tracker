/**
 * Replaces Date with a clock that starts at a chosen moment. It keeps ticking
 * at normal speed (the server compares row timestamps to notice rewrites) but
 * never looks at the machine's date.
 */
const RealDate = globalThis.Date;

export function installClock(t, startIso) {
  let base = RealDate.parse(startIso);
  let since = performance.now();
  const now = () => Math.floor(base + performance.now() - since);

  globalThis.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [now()]));
    }
    static now() {
      return now();
    }
  };
  t.after(() => {
    globalThis.Date = RealDate;
  });

  return {
    now,
    set(iso) {
      base = RealDate.parse(iso);
      since = performance.now();
    },
    advance({ hours = 0, minutes = 0, seconds = 0 }) {
      base += ((hours * 60 + minutes) * 60 + seconds) * 1000;
    }
  };
}
