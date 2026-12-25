import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ControlPanel } from "../ControlPanel";
import { DamagedDataNotice } from "../DamagedDataNotice";
import type { DamagedData } from "../../../store/types";

const FILE = "/data/store.json";
const KEPT = "/data/store.damaged-20270101-120000-1.json";
const LATER = KEPT.replace("0101", "0102");

function backendSays(data: Partial<DamagedData>) {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command !== "get_damaged_data") throw "not here";
    return { file: FILE, kept: [], entries: [], ...data };
  });
}

/** A start of the panel, with the first answer in. */
async function open(data: Partial<DamagedData>) {
  backendSays(data);
  const view = render(<DamagedDataNotice />);
  await act(async () => {});
  return view;
}

async function comeBack(data: Partial<DamagedData>) {
  backendSays(data);
  await act(async () => {
    fireEvent.focus(window);
  });
}

const notice = () => screen.getByRole("alert");
const gotIt = () => screen.getByRole("button", { name: "Got it" });

describe("DamagedDataNotice", () => {
  beforeEach(() => {
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    });
  });

  it("is on the panel and does not take the focus", async () => {
    backendSays({ kept: [KEPT] });
    render(<ControlPanel />);
    expect(await screen.findByText(KEPT)).toBeInTheDocument();
    expect(document.body).toHaveFocus();
  });

  it("is an empty region when nothing is damaged", async () => {
    await open({});
    expect(notice()).toBeEmptyDOMElement();
  });

  it("names a kept file until the keyboard says Got it, also later", async () => {
    const first = await open({ kept: [KEPT] });
    expect(notice()).toHaveTextContent("started fresh");
    expect(notice()).toHaveTextContent("import it in Settings");
    expect(notice()).not.toHaveTextContent("cannot be read");

    const user = userEvent.setup();
    await user.tab();
    expect(gotIt()).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(notice()).toBeEmptyDOMElement();
    expect(notice()).toHaveFocus();

    first.unmount();
    const second = await open({ kept: [KEPT] });
    expect(notice()).toBeEmptyDOMElement();
    second.unmount();
    await open({ kept: [KEPT, LATER] });
    expect(screen.getByText(LATER)).toBeInTheDocument();
    expect(screen.queryByText(KEPT)).toBeNull();
  });

  it("names damaged entries, and again after the next start", async () => {
    const entries = ["pet", "pet_active_quest"];
    const first = await open({ entries });
    expect(notice()).toHaveTextContent("This is about: pet, quest.");
    expect(notice()).toHaveTextContent("import a backup or reset the app");
    expect(notice()).toHaveTextContent("sessions and tasks may not count");
    expect(notice()).not.toHaveTextContent("running timer");
    expect(screen.getByText(FILE)).toBeInTheDocument();

    await userEvent.click(gotIt());
    await comeBack({ entries });
    expect(notice()).toBeEmptyDOMElement();
    await comeBack({ entries: [...entries, "coins"] });
    expect(notice()).toHaveTextContent("pet, quest, coins");

    first.unmount();
    await open({ entries });
    expect(notice()).toHaveTextContent("pet, quest");
  });

  it("goes away when a reset has repaired the timer", async () => {
    let timerSaved = () => {};
    vi.mocked(listen).mockImplementation(async (_event, handler) => {
      timerSaved = () => handler({} as never);
      return () => {};
    });
    await open({ entries: ["timer_runtime"] });
    expect(notice()).toHaveTextContent("start it and press Reset");
    backendSays({});
    await act(async () => timerSaved());
    expect(notice()).toBeEmptyDOMElement();
  });

  it("can be dismissed when nothing can be remembered", async () => {
    vi.stubGlobal("localStorage", undefined);
    await open({ kept: [KEPT] });
    await userEvent.click(gotIt());
    expect(notice()).toBeEmptyDOMElement();
  });
});
