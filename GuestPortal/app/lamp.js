// The one lamp guests may use, through Home Assistant.
//
// A Home Assistant token can't be limited to one lamp, so the limit is here:
// which lamp is the host's choice, never the visitor's, and a visitor can only
// switch it, dim it and change how warm it is.
const TIMEOUT_MS = 5_000;
const LAMP = /^light\.[a-z0-9_]+$/;
const HOLD = /^input_boolean\.[a-z0-9_]+$/;

export class LampError extends Error {}
export const isLamp = (id) => LAMP.test(id);
export const isHold = (id) => HOLD.test(id);

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

// What a visitor sent, as a change we know, or null.
export function readChange(body) {
  const keys = Object.keys(body ?? {});
  if (keys.length !== 1) return null;
  const [key] = keys;
  const value = body[key];
  if (key === 'on') return typeof value === 'boolean' ? { on: value } : null;
  if (key === 'brightness' || key === 'kelvin') return Number.isInteger(value) ? { [key]: value } : null;
  return null;
}

export function createLamp({ cfg, settings, fetch: get = fetch, log = console }) {
  async function call(path, body) {
    let res;
    try {
      res = await get(`${cfg.url}/api/${path}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
        headers: { authorization: `Bearer ${cfg.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      });
    } catch (err) { throw new LampError(`Home Assistant can’t be reached at ${cfg.url} (${err.cause?.code || err.name}).`); }
    if (!res.ok) {
      await res.body?.cancel();
      throw new LampError(res.status === 401 ? 'Home Assistant refused the token.' : res.status === 404 ? 'Home Assistant doesn’t know this lamp.' : `Home Assistant answered with an error (HTTP ${res.status}).`);
    }
    try { return await res.json(); } catch { throw new LampError('Home Assistant sent an answer that is not JSON.'); }
  }

  const shown = () => { const { lamp } = settings(); return lamp.show && isLamp(lamp.entity) ? lamp : null; };

  // { on, brightness, kelvin, min, max }, or null while the lamp has no power.
  async function state() {
    const { state: now, attributes: a = {} } = await call(`states/${shown().entity}`);
    if (now !== 'on' && now !== 'off') return null;
    const modes = a.supported_color_modes ?? [];
    return {
      on: now === 'on',
      brightness: modes.some((m) => m !== 'onoff') ? clamp(Math.round(((a.brightness ?? 255) / 255) * 100), 1, 100) : null,
      ...(modes.includes('color_temp') && a.min_color_temp_kelvin < a.max_color_temp_kelvin
        ? { min: a.min_color_temp_kelvin, max: a.max_color_temp_kelvin, kelvin: a.color_temp_kelvin ?? a.min_color_temp_kelvin } : { kelvin: null }),
    };
  }

  return {
    available: () => Boolean(shown()),
    state,
    async change(wanted) {
      const { entity, hold } = shown();
      const data = { entity_id: entity };
      if (wanted.brightness !== undefined) data.brightness_pct = clamp(wanted.brightness, 1, 100);
      if (wanted.kelvin !== undefined) {
        const now = await state();
        if (!now?.kelvin) throw new LampError('This lamp can’t change its colour temperature.');
        data.color_temp_kelvin = clamp(wanted.kelvin, now.min, now.max);
      }
      // First, or an automation could undo the change in between. The lamp
      // still works if this fails.
      if (hold) await call('services/input_boolean/turn_on', { entity_id: hold }).catch((err) => log.error(`lamp: ${err.message}`));
      await call(`services/light/${wanted.on === false ? 'turn_off' : 'turn_on'}`, data);
    },
    // For the admin page: every lamp, and every switch that could hold
    // automations back.
    async choices() {
      const all = await call('states');
      if (!Array.isArray(all)) throw new LampError('Home Assistant sent an unexpected list.');
      const pick = (ok) => all.filter((s) => ok(s.entity_id)).map((s) => ({ id: s.entity_id, name: String(s.attributes?.friendly_name || s.entity_id) }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { lamps: pick(isLamp), holds: pick(isHold) };
    },
  };
}
