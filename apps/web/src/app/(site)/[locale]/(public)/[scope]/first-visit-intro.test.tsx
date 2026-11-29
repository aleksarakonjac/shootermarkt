// @vitest-environment jsdom
import { StrictMode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FirstVisitIntro } from "./first-visit-intro";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("../components/LocaleSwitcher", () => ({ LocaleSwitcher: () => null }));

afterEach(cleanup);

it("shows only on the first visit", () => {
  localStorage.clear();
  const first = render(<StrictMode><FirstVisitIntro /></StrictMode>);
  expect(screen.queryByRole("heading")).not.toBeNull();
  first.unmount();

  render(<FirstVisitIntro />);
  expect(screen.queryByRole("heading")).toBeNull();
});
