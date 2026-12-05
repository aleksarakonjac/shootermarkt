import { act, fireEvent, render, screen } from "@testing-library/react";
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
    render(<ResultShots resultId={7} disciplineCode="ARM" decimals locale="sr" toggle="show" />);
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /prikaži metu/i })); });
    expect(fetchMock).toHaveBeenCalledWith("/api/results/7/shots");
    expect(await screen.findByRole("img", { name: /meta/i })).toBeInTheDocument();
  });

  it("shows the target by default and lets the viewer hide it", async () => {
    stub(false);
    render(<ResultShots resultId={7} disciplineCode="ARM" decimals locale="sr" toggle="hide" />);
    expect(await screen.findByRole("img", { name: /meta/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /sakrij metu/i }));
    expect(screen.queryByRole("img", { name: /meta/i })).not.toBeInTheDocument();
  });

  it("shows only the page's stage, without stage tabs, on the competition page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [
      { stage: "qual", shots: [shot(1), shot(2), shot(3)], live: false },
      { stage: "final", shots: [shot(1), shot(2)], live: false },
    ] }) })));
    render(<ResultShots resultId={7} disciplineCode="ARM" decimals locale="sr" stage="final" />);
    expect(await screen.findByRole("img", { name: /meta: 2 pogodaka/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Kvalifikacije" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Finale" })).not.toBeInTheDocument();
  });

  it("offers each shot of a picked series and highlights the chosen one", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [{ stage: "qual", live: false, shots: [
      { ...shot(1), g: 0, s: 10.1 }, { ...shot(2), g: 0, s: 9.4 }, { ...shot(3), g: 1, s: 10.6 }, { ...shot(4), g: 1, s: 10.2 },
    ] }] }) })));
    const { container } = render(<ResultShots resultId={7} disciplineCode="ARM" decimals locale="sr" />);
    expect(await screen.findByText("Serije")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pogodak 3/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Serija 2" }));
    expect(screen.queryByRole("button", { name: /pogodak 1\b/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /pogodak 3/i }));
    const latest = container.querySelector("circle.target__hole--latest")!;
    expect(latest.getAttribute("cx")).toBe(String(shot(3).x));
  });

  it("refreshes every 30 s while the stage is still being shot", async () => {
    vi.useFakeTimers();
    const fetchMock = stub(true);
    render(<ResultShots resultId={7} disciplineCode="ARM" decimals locale="sr" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops refreshing once the stage is finished", async () => {
    vi.useFakeTimers();
    const fetchMock = stub(false);
    render(<ResultShots resultId={7} disciplineCode="ARM" decimals locale="sr" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the button and says so when a shooter has no shots yet", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [] }) })));
    render(<ResultShots resultId={7} disciplineCode="ARM" decimals locale="sr" toggle="show" />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /prikaži metu/i })); });
    expect(await screen.findByText(/nema pogodaka/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sakrij metu/i })).toBeInTheDocument();
  });

  it("says shots are coming while the shooter has not fired yet", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ stages: [{ stage: "qual", shots: [], live: true }] }) })));
    render(<ResultShots resultId={7} disciplineCode="ARM" decimals locale="sr" toggle="show" />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /prikaži metu/i })); });
    expect(await screen.findByText(/još nema pogodaka/i)).toBeInTheDocument();
  });
});
