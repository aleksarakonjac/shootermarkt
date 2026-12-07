import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResultShots } from "./ResultShots";

const shot = (n: number) => ({ n, g: 0, s: 10.2, w: 10, i: false, x: n / 10, y: 0, t: null });
const stub = (live: boolean) => {
  const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ stages: [{ stage: "qual", shots: [shot(1), shot(2)], live }] }) }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("ResultShots", () => {
  it("waits for the target button before loading shots", async () => {
    const fetchMock = stub(false);
    render(<ResultShots resultId={7} disciplineCode="ARM" locale="sr" toggle="show" />);
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /prikaži metu/i })); });
    expect(fetchMock).toHaveBeenCalledWith("/api/results/7/shots");
    expect(await screen.findByRole("img", { name: /meta/i })).toBeInTheDocument();
  });

  it("shows the target by default and lets the viewer hide it", async () => {
    stub(false);
    render(<ResultShots resultId={7} disciplineCode="ARM" locale="sr" toggle="hide" />);
    expect(await screen.findByRole("img", { name: /meta/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /sakrij metu/i }));
    // Zatvaranje je animirano: meta se skida tek kad animacija prođe.
    await waitFor(() => expect(screen.queryByRole("img", { name: /meta/i })).not.toBeInTheDocument());
  });

  it("shows only the page's stage, without stage tabs, on the competition page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [
      { stage: "qual", shots: [shot(1), shot(2), shot(3)], live: false },
      { stage: "final", shots: [shot(1), shot(2)], live: false },
    ] }) })));
    render(<ResultShots resultId={7} disciplineCode="ARM" locale="sr" stage="final" />);
    expect(await screen.findByRole("img", { name: /meta: 2 pogodaka/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Kvalifikacije" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Finale" })).not.toBeInTheDocument();
  });

  it("offers each shot of a picked series and highlights the chosen one", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [{ stage: "qual", live: false, shots: [
      { ...shot(1), g: 0, s: 10.1 }, { ...shot(2), g: 0, s: 9.4 }, { ...shot(3), g: 1, s: 10.6 }, { ...shot(4), g: 1, s: 10.2 },
    ] }] }) })));
    const { container } = render(<ResultShots resultId={7} disciplineCode="ARM" locale="sr" />);
    expect(await screen.findByText("Serije")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pogodak 3/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Serija 2" }));
    expect(screen.queryByRole("button", { name: /pogodak 1\b/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /pogodak 3/i }));
    const latest = container.querySelector("circle.target__hole--latest")!;
    expect(latest.getAttribute("cx")).toBe(String(shot(3).x));
  });

  it("shows sport pistol precision and rapid fire on their own targets", async () => {
    const shots = Array.from({ length: 40 }, (_, i) => ({ ...shot(i + 1), g: Math.floor(i / 10), w: 9, s: 9 }));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [{ stage: "qual", shots, live: false }] }) })));
    render(<ResultShots resultId={7} disciplineCode="SPW" locale="sr" />);
    expect(await screen.findByRole("img", { name: "Precizna paljba: 30 pogodaka" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Brza paljba: 10 pogodaka" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Serija 4" }));
    expect(screen.queryByRole("img", { name: /Precizna/ })).not.toBeInTheDocument();
    expect(screen.getByText("Srednja tačka")).toBeInTheDocument();
  });

  it("shows hit finals with each shot's decimal value and whether it hit", async () => {
    const shots = [
      { n: 1, g: 0, s: 1, w: 1, i: false, x: -14.57, y: 1.53, t: null },
      { n: 2, g: 0, s: 0, w: 0, i: false, x: 46.82, y: -68.89, t: null },
      { n: 3, g: 1, s: 1, w: 1, i: false, x: -0.82, y: 40.53, t: null },
    ];
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [{ stage: "final", shots, live: false }] }) })));
    const { container } = render(<ResultShots resultId={7} disciplineCode="RFPM" locale="sr" />);
    fireEvent.click(await screen.findByRole("button", { name: "Serija 1" }));
    expect(screen.getByRole("button", { name: "Pogodak 1: 10.9, pogođen" })).toHaveTextContent("10.9");
    expect(screen.getByRole("button", { name: "Pogodak 2: 9.2, promašaj" })).toHaveTextContent("9.2");
    expect(screen.getByTestId("shot-line")).toHaveTextContent("Serija 1: 1/2");
    expect(container.querySelectorAll("circle.target__hole--miss")).toHaveLength(1);
  });

  it("names 3P final series by position and groups the elimination shots", async () => {
    const sizes = [10, 10, 5, 5, 1, 1, 1];
    let n = 0;
    const shots = sizes.flatMap((size, g) => Array.from({ length: size }, () => ({ ...shot(++n), g })));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [{ stage: "final", shots, live: false }] }) })));
    render(<ResultShots resultId={7} disciplineCode="R3PM" locale="sr" stage="final" />);
    expect(await screen.findByText("Klečeći")).toBeInTheDocument();
    expect(screen.getByText("Stojeći")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stojeći – eliminacija" }));
    expect(screen.getAllByRole("button", { name: /^pogodak \d+/i })).toHaveLength(3);
    expect(screen.getByRole("img", { name: /meta: 3 pogodaka/i })).toBeInTheDocument();
  });

  it("puts focus on the series or shot that was clicked, so arrow keys work where a click does not focus (Safari, Firefox)", async () => {
    let n = 0;
    const shots = [10, 10].flatMap((size, g) => Array.from({ length: size }, () => ({ ...shot(++n), g })));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [{ stage: "qual", shots, live: false }] }) })));
    render(<ResultShots resultId={7} disciplineCode="APM" locale="sr" />);
    // fireEvent.click ne fokusira dugme, kao ni klik u Safariju: fokus mora da postavi komponenta.
    fireEvent.click(await screen.findByRole("button", { name: "Serija 2" }));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Serija 2");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Serija 1");
    fireEvent.click(screen.getByRole("button", { name: /^Pogodak 3:/ }));
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Pogodak 3:/);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Pogodak 4:/);
  });

  it("moves focus without scrolling the page back to the selector", async () => {
    const shots = Array.from({ length: 20 }, (_, i) => ({ ...shot(i + 1), g: Math.floor(i / 10) }));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [{ stage: "qual", shots, live: false }] }) })));
    render(<ResultShots resultId={7} disciplineCode="APM" locale="sr" />);
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    fireEvent.click(await screen.findByRole("button", { name: "Serija 1" }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(focus).toHaveBeenCalledTimes(3);
    expect(focus.mock.calls.every(([o]) => (o as FocusOptions | undefined)?.preventScroll === true)).toBe(true);
    focus.mockRestore();
  });

  it("moves between series and shots with the arrow keys, up/down by a row of five", async () => {
    let n = 0;
    const shots = [10, 10].flatMap((size, g) => Array.from({ length: size }, () => ({ ...shot(++n), g })));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [{ stage: "qual", shots, live: false }] }) })));
    render(<ResultShots resultId={7} disciplineCode="APM" locale="sr" />);
    const s1 = await screen.findByRole("button", { name: "Serija 1" });
    fireEvent.click(s1);
    // Strelice van komponente (fokus na stranici) ne diraju izbor i ne blokiraju skrol.
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(s1.getAttribute("aria-pressed")).toBe("true");
    s1.focus();
    const key = (k: string) => fireEvent.keyDown(document.activeElement!, { key: k });
    key("ArrowRight");
    // Fokus prati izbor, pa okvir nije na staroj seriji.
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Serija 2");
    expect(screen.getByRole("button", { name: "Serija 2" }).getAttribute("aria-pressed")).toBe("true");
    const pressed = () => screen.getAllByRole("button", { name: /^pogodak/i }).find((b) => b.getAttribute("aria-pressed") === "true")?.getAttribute("aria-label");
    key("ArrowDown");
    expect(pressed()).toMatch(/^Pogodak 11:/);
    key("ArrowDown");
    expect(pressed()).toMatch(/^Pogodak 16:/);
    key("ArrowLeft");
    expect(pressed()).toMatch(/^Pogodak 15:/);
    key("ArrowRight");
    key("ArrowUp");
    expect(pressed()).toBe("Pogodak 11: 10");
    // Iz prvog reda pogodaka strelica gore vraća na red serija, pa levo/desno menja seriju.
    key("ArrowUp");
    expect(pressed()).toBeUndefined();
    key("ArrowLeft");
    expect(screen.getByRole("button", { name: "Serija 1" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("shows whole-number shot scores in 3P qualification", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [{ stage: "qual", live: false, shots: [shot(1), { ...shot(2), g: 1 }] }] }) })));
    render(<ResultShots resultId={7} disciplineCode="R3PM" locale="sr" />);
    fireEvent.click(await screen.findByRole("button", { name: "Klečeći 1" }));
    expect(screen.getByRole("button", { name: /pogodak 1/i }).textContent).toBe("10");
  });

  it("shows the picked series' value on the left and the shot's on the right below the target", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [{ stage: "qual", live: false, shots: [
      { ...shot(1), g: 0, s: 10.1 }, { ...shot(2), g: 0, s: 9.4 }, { ...shot(3), g: 1, s: 10.6 }, { ...shot(4), g: 1, s: 10.2 },
    ] }] }) })));
    render(<ResultShots resultId={7} disciplineCode="ARM" locale="sr" />);
    fireEvent.click(await screen.findByRole("button", { name: "Serija 2" }));
    const line = () => screen.getByTestId("shot-line").textContent;
    expect(line()).toBe("Serija 2: 20.8");
    fireEvent.click(screen.getByRole("button", { name: /pogodak 3/i }));
    expect(line()).toBe("Serija 2: 20.8Pogodak 3: 10.6");
  });

  it("refreshes every 30 s while the stage is still being shot", async () => {
    vi.useFakeTimers();
    const fetchMock = stub(true);
    render(<ResultShots resultId={7} disciplineCode="ARM" locale="sr" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops refreshing once the stage is finished", async () => {
    vi.useFakeTimers();
    const fetchMock = stub(false);
    render(<ResultShots resultId={7} disciplineCode="ARM" locale="sr" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the button and says so when a shooter has no shots yet", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [] }) })));
    render(<ResultShots resultId={7} disciplineCode="ARM" locale="sr" toggle="show" />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /prikaži metu/i })); });
    expect(await screen.findByText(/nema pogodaka/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sakrij metu/i })).toBeInTheDocument();
  });

  it("says shots are coming while the shooter has not fired yet", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [{ stage: "qual", shots: [], live: true }] }) })));
    render(<ResultShots resultId={7} disciplineCode="ARM" locale="sr" toggle="show" />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /prikaži metu/i })); });
    expect(await screen.findByText(/još nema pogodaka/i)).toBeInTheDocument();
  });
});
