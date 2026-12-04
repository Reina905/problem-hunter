"use client";

import { useRef, useState, type KeyboardEvent, type Ref } from "react";
import { useListboxPopup } from "../../components/combobox/useListboxPopup";
import { Icon } from "../../components/icons/Icon";
import { LiveRegion } from "../../components/live-region/LiveRegion";
import {
  MAX_LANGUAGES,
  moveHighlight,
  toggleLanguage,
  typeAheadMatch,
  type Highlight,
} from "./combobox-model";
import { DISCOVER_PLACEHOLDERS } from "./discover-model";
import { DISCOVER_LANGUAGES } from "./languages";

export const LANGUAGE_CAP_MESSAGE = "You can choose up to five languages.";
const TYPE_AHEAD_WINDOW_MS = 500;

export interface LanguageMultiselectProps {
  readonly id: string;
  /** Selected ISO 639-1 codes. */
  readonly selected: readonly string[];
  /** Receives the new selection in Language_List order. */
  readonly onChange: (codes: readonly string[]) => void;
  readonly comboboxRef?: Ref<HTMLDivElement>;
  readonly errorId?: string;
  readonly errorMessage?: string;
}

function nameOf(code: string): string {
  return DISCOVER_LANGUAGES.find((language) => language.code === code)?.name ?? code;
}

function isPrintable(event: KeyboardEvent): boolean {
  return (
    event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey
  );
}

/** Select-only combobox with a multi-select listbox and chips (Requirement 40.8 to 40.10). */
export function LanguageMultiselect({
  id,
  selected,
  onChange,
  comboboxRef,
  errorId,
  errorMessage,
}: LanguageMultiselectProps) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState<Highlight>(null);
  const [announcement, setAnnouncement] = useState("");
  const typed = useRef({ text: "", at: 0 });
  const localRef = useRef<HTMLDivElement | null>(null);
  const labelId = `${id}-label`;
  const full = selected.length >= MAX_LANGUAGES;

  const popup = useListboxPopup({
    open,
    highlight,
    onClose: () => {
      setOpen(false);
      setHighlight(null);
    },
  });

  function setRefs(node: HTMLDivElement | null): void {
    localRef.current = node;
    if (typeof comboboxRef === "function") comboboxRef(node);
    else if (comboboxRef !== undefined && comboboxRef !== null) comboboxRef.current = node;
  }

  function openPopup(): void {
    const firstSelected = DISCOVER_LANGUAGES.findIndex((language) =>
      selected.includes(language.code),
    );
    setOpen(true);
    setHighlight(firstSelected >= 0 ? firstSelected : 0);
  }

  function toggle(code: string): void {
    const result = toggleLanguage(selected, code, DISCOVER_LANGUAGES);
    if (result.blocked) {
      setAnnouncement(LANGUAGE_CAP_MESSAGE);
      return;
    }
    onChange(result.selected);
    const wasSelected = selected.includes(code);
    setAnnouncement(
      `${nameOf(code)} ${wasSelected ? "removed" : "selected"}. ${result.selected.length} of ${MAX_LANGUAGES} languages chosen.`,
    );
  }

  function remove(code: string): void {
    const result = toggleLanguage(selected, code, DISCOVER_LANGUAGES);
    onChange(result.selected);
    setAnnouncement(
      `${nameOf(code)} removed. ${result.selected.length} of ${MAX_LANGUAGES} languages chosen.`,
    );
    localRef.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    // Keys on a chip's remove button keep their button meaning.
    if (event.target !== event.currentTarget) return;
    const count = DISCOVER_LANGUAGES.length;
    const key = event.key;
    if (!open) {
      if (key === "Enter" || key === " " || key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault();
        openPopup();
      } else if (isPrintable(event)) {
        const match = typeAhead(key, null);
        if (match !== null) {
          setOpen(true);
          setHighlight(match);
        }
      }
      return;
    }
    switch (key) {
      case "ArrowDown":
      case "ArrowUp":
      case "Home":
      case "End":
        event.preventDefault();
        setHighlight(moveHighlight(highlight, count, key));
        return;
      case "Enter":
      case " ": {
        event.preventDefault();
        const language = highlight === null ? undefined : DISCOVER_LANGUAGES[highlight];
        if (language !== undefined) toggle(language.code);
        return;
      }
      case "Escape":
        event.preventDefault();
        setOpen(false);
        setHighlight(null);
        return;
      case "Tab":
        setOpen(false);
        setHighlight(null);
        return;
      default:
        if (isPrintable(event)) {
          const match = typeAhead(key, highlight);
          if (match !== null) setHighlight(match);
        }
    }
  }

  /**
   * Characters typed within 500 ms form one buffer. A buffer that grows keeps
   * searching from the highlight; a new buffer searches after it.
   */
  function typeAhead(char: string, current: Highlight): number | null {
    const now = Date.now();
    const continuing = now - typed.current.at <= TYPE_AHEAD_WINDOW_MS && typed.current.text !== "";
    const text = continuing ? typed.current.text + char : char;
    typed.current = { text, at: now };
    const from = continuing ? (current ?? 0) : (current ?? -1) + 1;
    return typeAheadMatch(text, DISCOVER_LANGUAGES, from);
  }

  const invalid = errorMessage !== undefined;

  return (
    <div className="discover-field">
      <label id={labelId} onClick={() => localRef.current?.focus()}>
        Languages
      </label>
      <div className="combobox" ref={popup.containerRef} onBlur={popup.onBlur}>
        <div
          ref={setRefs}
          id={id}
          role="combobox"
          tabIndex={0}
          className="combobox-control"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={popup.listboxId}
          aria-activedescendant={open && highlight !== null ? popup.optionId(highlight) : undefined}
          aria-labelledby={labelId}
          aria-required="true"
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? errorId : undefined}
          onKeyDown={onKeyDown}
          onClick={(event) => {
            if (event.target !== event.currentTarget && event.target instanceof Element) {
              if (event.target.closest("button") !== null) return;
            }
            if (open) {
              setOpen(false);
              setHighlight(null);
            } else {
              openPopup();
            }
          }}
        >
          {selected.length === 0 ? (
            <span className="combobox-placeholder">{DISCOVER_PLACEHOLDERS.languages}</span>
          ) : (
            <span className="combobox-chips">
              {selected.map((code) => (
                <span key={code} className="combobox-chip">
                  {nameOf(code)}
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={`Remove ${nameOf(code)}`}
                    onClick={() => remove(code)}
                  >
                    <Icon id="close" size={14} />
                  </button>
                </span>
              ))}
            </span>
          )}
          <Icon id="chevron-down" size={18} className="combobox-caret" />
        </div>
        {open ? (
          <ul
            id={popup.listboxId}
            role="listbox"
            aria-multiselectable="true"
            aria-labelledby={labelId}
            className="combobox-popup"
            onMouseDown={popup.onMouseDown}
          >
            {DISCOVER_LANGUAGES.map((language, index) => {
              const isSelected = selected.includes(language.code);
              return (
                <li
                  key={language.code}
                  id={popup.optionId(index)}
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={full && !isSelected ? true : undefined}
                  className="combobox-option"
                  data-highlighted={highlight === index ? "true" : undefined}
                  onClick={() => toggle(language.code)}
                >
                  {language.name}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
      <LiveRegion message={announcement} className="discover-live" />
      {invalid ? <p id={errorId}>{errorMessage}</p> : null}
    </div>
  );
}
