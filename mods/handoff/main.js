// Handoff: move this space's git checkout, its uncommitted work and its agent
// to another Herdr machine. A dialog: pick the machine, the agent and the
// options; it shows the CLI's plan (what moves, every step), then runs
// `herdr-handoff send` and shows each step as it happens.
//
// All the work is in the CLI (bin/herdr-handoff, see the repo's README): a
// mod's exec has no stdin and mods share one JS thread. This mod only starts
// the CLI and reads its JSON.
//
// Open: `mod.open:handoff` (bind a key in keys.json, or the palette), or
// `herdr-app do mod.open --name handoff`, the handoff-button mod, or the
// handoff-menu terminal right-click. Props: {space?} or {terminal?}
// (default: the focused space), and {to?: <machine|here>} to preselect the
// target (the Summary mod's chat does). Commands: handoff.to:<machine|here>, handoff.agent:<name>,
// handoff.resume (toggle), handoff.send, handoff.refresh, handoff.close.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, machines, spaces, terminals, panes, focused, theme, props, closeOverlay, run, nextCommand, readTextFile, home, setShared, notify } from "herdr";
import { CLI } from "./where.js";

const I = (name) => `mods/workspace-chrome/${name}.svg`;
const AGENTS = ["claude", "omp", "codex", "none"];
const HERE = "here";

// Plans by source + options, kept for the next open (herdr-mod rule 3).
const PLANS = new Map();
const PLAN_TTL = 20_000;
function remember(key, value) {
  PLANS.delete(key);
  PLANS.set(key, value);
  while (PLANS.size > 12) PLANS.delete(PLANS.keys().next().value);
}

// The last JSON object in the CLI's stdout.
function lastJson(text) {
  const t = (text ?? "").trim();
  try { return JSON.parse(t); } catch {}
  const lines = t.split("\n").filter((l) => l.startsWith("{"));
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch {}
  }
  return null;
}

export default class Handoff extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(300, () => this.handle.focus());
    this.source = this.findSource();
    this.to = null;
    this.agent = null; // null: the CLI's default (the source agent's kind)
    this.resume = false;
    this.stopLocal = false;
    this.plan = null; // { state: "loading" | "ok" | "error", plan, error, at }
    this.run = null; // { state: "sending" | "done" | "error", events: {}, order, result, error, file }
    const targets = this.targets();
    const asked = props()?.to;
    const to = targets.includes(asked) ? asked : targets.length === 1 ? targets[0] : null;
    if (to) { this.to = to; this.refresh(cx); }
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "send") this.send(cx);
        else if (c === "refresh") this.refresh(cx, true);
        else if (c === "close") this.close();
        else if (c === "resume") this.pick("resume", !this.resume, cx);
        else if (c.startsWith("to:")) this.pick("to", c.slice(3) || HERE, cx);
        else if (c.startsWith("agent:") && AGENTS.includes(c.slice(6))) this.pick("agent", c.slice(6), cx);
        cx.notify();
      }
    });
    // While a send runs, read its events file (local, written by the CLI).
    cx.timer.every(500, (cx) => {
      if (this.run?.state !== "sending") return;
      cx.spawn(async (cx) => {
        if (await this.readEvents()) cx.notify();
      });
    });
  }

  // The space to hand off and the folder in it: the focused terminal's folder
  // when it is in that space, else the space's folder.
  // props.terminal (a right-click on it): that terminal's folder and space.
  findSource() {
    const f = focused();
    const p = props() ?? {};
    if (p.terminal) {
      const term = terminals().find((x) => x.address === p.terminal);
      const pane = panes().find((x) => x.terminal === p.terminal);
      const machine = p.terminal.includes("/") ? p.terminal.split("/")[0] : null;
      // The space: the one holding the terminal's pane, else its label.
      const label = term?.labels?.["herdr.space"];
      const sp = spaces().find((s) => (pane && s.tabs.some((tb) => tb.id === pane.tab)) || (label && (s.id === label || s.id === `${machine}/${label}`)));
      const spaceId = sp?.id ?? label ?? null;
      const dir = pane?.cwd || term?.cwd || sp?.folder || null;
      return { id: sp?.id ?? spaceId, name: sp?.name ?? p.terminal, machine, dir, branch: sp?.branch ?? null, terminal: p.terminal };
    }
    const sp = spaces().find((s) => s.id === (p.space ?? f?.space));
    if (!sp) return null;
    const dir = f?.space === sp.id && f?.cwd ? f.cwd : sp.folder || null;
    return { id: sp.id, name: sp.name, machine: sp.machine ?? null, dir, branch: sp.branch };
  }

  // Machines to hand off to: every reachable one but the source's own.
  targets() {
    const from = this.source?.machine ?? null;
    return machines()
      .filter((m) => m.layout !== "unavailable" && (m.name ?? null) !== from)
      .map((m) => m.name ?? HERE);
  }

  args(cmd) {
    const s = this.source;
    const a = [cmd, "--from", s.dir, "--to", this.to, "--json"];
    if (s.machine) a.push("--on-from", s.machine);
    if (s.terminal) a.push("--terminal", s.terminal);
    if (this.agent) a.push("--agent", this.agent);
    if (this.resume) a.push("--resume");
    if (this.stopLocal) a.push("--stop-local");
    return a;
  }

  key() {
    return JSON.stringify([this.source?.machine, this.source?.dir, this.to, this.agent, this.resume, this.stopLocal]);
  }

  refresh(cx, force = false) {
    if (!this.source?.dir || !this.to || this.run?.state === "sending") return;
    const key = this.key();
    const cached = PLANS.get(key);
    if (cached && !force) {
      this.plan = cached;
      if (cached.state !== "loading" && Date.now() - cached.at < PLAN_TTL) return;
    }
    const entry = { state: "loading", plan: cached?.plan ?? null, error: null, at: Date.now() };
    remember(key, entry);
    this.plan = entry;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec(CLI, this.args("plan")).catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
      const j = lastJson(r.stdout);
      const done = j?.steps
        ? { state: "ok", plan: j, error: null, at: Date.now() }
        : { state: "error", plan: null, error: j?.error || (r.stderr || r.stdout || `exit ${r.code}`).trim(), at: Date.now() };
      remember(key, done);
      if (this.key() === key) this.plan = done;
      cx.notify();
    });
  }

  pick(field, value, cx) {
    if (this.run) return;
    this[field] = value;
    this.refresh(cx);
    cx.notify();
  }

  send(cx) {
    const p = this.plan?.plan;
    if (!p?.ok || this.plan.state !== "ok" || this.run) return;
    const file = `${home()}/.config/herdr-handoff/events/${Date.now()}.jsonl`;
    this.run = { state: "sending", events: {}, order: p.steps.map((s) => s.id), titles: Object.fromEntries(p.steps.map((s) => [s.id, s.title])), result: null, error: null, file, seen: 0 };
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec(CLI, [...this.args("send"), "--events", file]).catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
      await this.readEvents();
      const j = lastJson(r.stdout);
      if (r.code === 0 && j?.result) {
        this.run.state = "done";
        this.run.result = j.result;
        const sp = j.result.space;
        setShared("handoff.last", { from: this.source.id, to: this.to, worktree: j.result.target?.worktree, space: sp?.space ?? null, at: Date.now() });
        notify({ title: `Handed off to ${this.to}`, body: j.result.target?.worktree ?? "", level: "info", ...(sp?.space ? { action: { name: "space.select", args: { id: sp.space } } } : {}) });
      } else {
        this.run.state = "error";
        this.run.error = j?.error || (r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").slice(-6).join("\n");
      }
      PLANS.delete(this.key());
      cx.notify();
    });
  }

  // New lines of the events file into this.run.events. True when something changed.
  async readEvents() {
    const run = this.run;
    if (!run) return false;
    const text = await readTextFile(run.file).catch(() => null);
    if (!text) return false;
    const lines = text.split("\n").filter(Boolean);
    if (lines.length === run.seen) return false;
    for (const line of lines.slice(run.seen)) {
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (!ev.step) continue;
      const cur = run.events[ev.step] ?? {};
      if (ev.done) run.events[ev.step] = { state: "done", detail: ev.detail ?? null };
      else if (ev.progress != null) run.events[ev.step] = { ...cur, state: "working", detail: ev.title };
      else run.events[ev.step] = { ...cur, state: cur.state === "done" ? "done" : "working" };
      if (!run.order.includes(ev.step)) { run.order.push(ev.step); run.titles[ev.step] = ev.title; }
    }
    run.seen = lines.length;
    return true;
  }

  close() {
    closeOverlay(props()?.overlay);
  }

  onKey(e, cx) {
    if (e.key === "escape") { this.close(); cx.stop_propagation(); }
    else if (e.key === "enter") { if (this.run?.state === "done") this.openSpace(); else this.send(cx); cx.stop_propagation(); }
  }

  openSpace() {
    const id = this.run?.result?.space?.space;
    if (id) run("space.select", { id });
    this.close();
  }

  // ---- view ----

  chip(t, id, label, on, click, { disabled = false } = {}) {
    return div()
      .id(id)
      .h(28)
      .px(11)
      .flex()
      .items_center()
      .gap(6)
      .rounded(7)
      .border_1()
      .border_color(on ? t.accent : t.input)
      .bg(on ? t.accent + "22" : t.raised)
      .text_size(12.5)
      .text_color(on ? t.foreground : t.muted)
      .when(disabled, (el) => el.opacity(0.45))
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(click))
      .child(label);
  }

  toggle(t, id, label, sub, on, click) {
    return h_flex()
      .id(id)
      .gap(10)
      .py(4)
      .items_center()
      .cursor_pointer()
      .on_click(click)
      .child(
        div()
          .w(30).h(17).rounded(9).p(2).flex()
          .bg(on ? t.accent : t.input)
          .when(on, (el) => el.justify_end())
          .child(div().w(13).h(13).rounded(7).bg(t.background)),
      )
      .child(v_flex().child(div().text_size(12.8).text_color(t.foreground).child(label)).child(div().text_size(11.5).text_color(t.dim).child(sub)));
  }

  button(t, id, label, click, { primary = false, disabled = false } = {}) {
    return div()
      .id(id)
      .h(32)
      .px(14)
      .flex()
      .items_center()
      .rounded(8)
      .text_size(12.8)
      .font_medium()
      .when(primary, (el) => el.bg(t.solid).text_color(t.solid_foreground))
      .when(!primary, (el) => el.border_1().border_color(t.input).bg(t.raised).text_color(t.foreground))
      .when(disabled, (el) => el.opacity(0.4))
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click(click))
      .child(label);
  }

  label(t, text) {
    return div().pt(14).pb(6).text_size(11.5).font_medium().text_color(t.dim).child(text);
  }

  mono(t, text) {
    return div().text_size(12).text_color(t.muted).child(text);
  }

  // What moves, from the plan.
  summary(t, p) {
    const s = p.source;
    const files = (list) => (list.length ? `${list.length}` : "0");
    const rows = [
      ["Branch", `${s.branch ?? "(detached)"} · ${s.commits.length} commit${s.commits.length === 1 ? "" : "s"}${s.upstream ? ` · ${s.ahead} ahead of ${s.upstream}` : ""}`],
      ["Changes", `${files(s.staged)} staged · ${files(s.unstaged)} unstaged · ${files(s.untracked)} untracked`],
      ["Ignored", s.ignored.length ? `${s.ignored.length} stay here (${s.ignored.slice(0, 3).join(", ")}${s.ignored.length > 3 ? ", …" : ""})` : "none"],
      ["Agent", `${p.target.agent}${p.target.resume ? ", conversation moves" : ", reads NOTE.md"}${s.agent ? ` (from ${s.agent})` : ""}`],
      ["Lands at", `${p.target.machine}: ${p.target.worktree}`],
    ];
    return v_flex().gap(3).children(
      rows.map(([k, v], i) =>
        h_flex().id(`sum-${i}`).gap(10).child(div().w(70).flex_none().text_size(12).text_color(t.dim).child(k)).child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(v))),
    );
  }

  notes(t, list, color, icon) {
    return v_flex().gap(4).pt(8).children(
      list.map((text, i) =>
        h_flex().id(`${icon}-${i}`).gap(8).items_start().p(8).rounded(8).bg(color + "14").border_1().border_color(color + "40")
          .child(svg(I(icon)).size(13).text_color(color))
          .child(div().flex_1().text_size(12.3).line_height("17px").text_color(t.foreground).child(text))),
    );
  }

  stepIcon(t, state) {
    if (state === "done") return svg(I("circle-check")).size(14).text_color(t.ansi2);
    if (state === "working") return svg(I("spinner")).size(13).text_color(t.working).spin(900);
    if (state === "failed") return svg(I("x")).size(13).text_color(t.blocked);
    return div().w(14).h(14).rounded(7).border_1().border_color(t.input);
  }

  steps(t) {
    const r = this.run;
    const list = r ? r.order.map((id) => ({ id, title: r.titles[id], ev: r.events[id] })) : (this.plan?.plan?.steps ?? []).map((s) => ({ id: s.id, title: s.title, ev: null }));
    return v_flex().gap(2).children(
      list.map(({ id, title, ev }) => {
        let state = ev?.state ?? "todo";
        if (r?.state === "error" && state === "working") state = "failed";
        return h_flex().id(`step-${id}`).gap(9).py(3).items_start()
          .child(div().pt(2).flex_none().child(this.stepIcon(t, state)))
          .child(
            v_flex().flex_1().min_w(0)
              .child(div().text_size(12.5).line_height("17px").text_color(state === "todo" ? t.muted : t.foreground).child(title))
              .when(Boolean(ev?.detail), (el) => el.child(div().truncate().text_size(11.5).text_color(t.dim).child(String(ev.detail))))
          );
      }),
    );
  }

  body(t) {
    if (!this.source) return div().pt(12).text_size(12.8).text_color(t.muted).child("No space is focused. Focus the space to hand off, then open Handoff again.");
    if (!this.source.dir) return div().pt(12).text_size(12.8).text_color(t.muted).child("This space has no folder. Focus a terminal in its git checkout, then open Handoff again.");
    const targets = this.targets();
    const locked = Boolean(this.run);
    // While and after a send, the choices give way to the progress.
    if (locked) {
      return v_flex()
        .child(this.label(t, `To ${this.to === HERE ? "this computer" : this.to}`))
        .when(Boolean(this.plan?.plan), (x) => x.child(this.summary(t, this.plan.plan)))
        .child(this.label(t, "Progress"))
        .child(this.steps(t))
        .when(this.run.state === "error", (x) => x.child(this.notes(t, [this.run.error + "\n\nRun Hand off again: it finishes the job without duplicates."], t.blocked, "x")));
    }
    const el = v_flex()
      .child(this.label(t, "Hand off to"))
      .child(
        targets.length
          ? h_flex().gap(6).flex_wrap().children(targets.map((m) => this.chip(t, `to-${m}`, m === HERE ? "This computer" : m, this.to === m, (_e, cx) => this.pick("to", m, cx), { disabled: locked })))
          : div().text_size(12.5).text_color(t.muted).child("No other machine is connected. Add one with Add a machine."),
      )
      .child(this.label(t, "Agent in the new space"))
      .child(h_flex().gap(6).children(AGENTS.map((a) => this.chip(t, `agent-${a}`, a, (this.agent ?? this.plan?.plan?.target?.agent) === a, (_e, cx) => this.pick("agent", a, cx), { disabled: locked }))))
      .child(
        v_flex().pt(10).gap(2)
          .child(this.toggle(t, "opt-resume", "Move the conversation", "claude: copies the session; omp: best effort. Off: the agent reads NOTE.md.", this.resume, (_e, cx) => this.pick("resume", !this.resume, cx)))
          .child(this.toggle(t, "opt-stop", "Stop the agent here first", "Interrupts the source agent before its conversation is copied.", this.stopLocal, (_e, cx) => this.pick("stopLocal", !this.stopLocal, cx))),
      );
    if (!this.to) return el;
    const pl = this.plan;
    if (!pl || (pl.state === "loading" && !pl.plan)) {
      return el.child(h_flex().pt(16).gap(8).items_center().text_size(12.5).text_color(t.muted).child(svg(I("spinner")).size(13).text_color(t.working).spin(900)).child(`Reading this checkout and ${this.to}…`));
    }
    if (pl.state === "error") return el.child(this.notes(t, [pl.error], t.blocked, "x"));
    const p = pl.plan;
    return el
      .child(h_flex().pt(16).pb(6).items_center().child(div().flex_1().text_size(11.5).font_medium().text_color(t.dim).child("What moves"))
        .when(pl.state === "loading", (x) => x.child(svg(I("spinner")).size(11).text_color(t.dim).spin(900))))
      .child(this.summary(t, p))
      .when(p.refuse.length > 0, (x) => x.child(this.notes(t, p.refuse, t.blocked, "x")))
      .when(p.warn.length > 0, (x) => x.child(this.notes(t, p.warn, t.working, "clock")))
      .child(this.label(t, "Steps"))
      .child(this.steps(t));
  }

  footer(t) {
    const r = this.run;
    const p = this.plan?.plan;
    const ready = this.plan?.state === "ok" && p?.ok;
    const right = h_flex().flex_none().gap(8);
    if (r?.state === "done") {
      right.child(this.button(t, "hh-close", "Close", () => this.close()));
      if (r.result?.space?.space) right.child(this.button(t, "hh-open", "Open the new space", () => this.openSpace(), { primary: true }));
    } else if (r?.state === "sending") {
      right.child(h_flex().gap(8).items_center().text_size(12.5).text_color(t.muted).child(svg(I("spinner")).size(13).text_color(t.working).spin(900)).child("Handing off…"));
    } else {
      right.child(this.button(t, "hh-cancel", "Cancel", () => this.close()));
      if (r?.state === "error") right.child(this.button(t, "hh-retry", "Hand off again", (_e, cx) => { this.run = null; this.send(cx); }, { primary: true }));
      else right.child(this.button(t, "hh-send", this.to ? `Hand off to ${this.to === HERE ? "this computer" : this.to}` : "Hand off", (_e, cx) => this.send(cx), { primary: true, disabled: !ready }));
    }
    return h_flex().pt(18).items_center()
      .child(div().flex_1().min_w(0).pr(10).truncate().text_size(11.5).text_color(t.dim).child(r?.state === "done" ? "Done. The new space is open there." : "Nothing is pushed to origin. Ignored files stay here."))
      .child(right);
  }

  render() {
    const t = theme();
    const s = this.source;
    return v_flex()
      .id("handoff")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.onKey(e, cx))
      .w_full()
      .min_h(0)
      .p(18)
      .bg(t.popover)
      .text_color(t.foreground)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().child("Hand off this space")).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .when(Boolean(s), (el) => el.child(div().pt(4).truncate().text_size(12.3).text_color(t.muted).child(`${s.name} · ${s.machine ?? "this computer"}${s.dir ? ` · ${s.dir}` : ""}`)))
      .child(v_flex().id("hh-body").max_h(520).min_h(0).flex_shrink(1).overflow_y_scroll().child(this.body(t)))
      .child(this.footer(t));
  }
}
