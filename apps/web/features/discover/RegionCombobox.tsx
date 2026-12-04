"use client";

import { useMemo, useState, type KeyboardEvent, type Ref } from "react";
import { useListboxPopup } from "../../components/combobox/useListboxPopup";
import { Icon } from "../../components/icons/Icon";
import { LiveRegion } from "../../components/live-region/LiveRegion";
import { rankRegions, reduceRegionKey } from "./combobox-model";
import { DISCOVER_PLACEHOLDERS } from "./discover-model";
import { REGION_LIST, type RegionOption } from "./regions";

export const NO_REGION_MATCH_MESSAGE = "No matching region. The text you typed will be used.";

export interface RegionComboboxProps {
  readonly id: string;
  /** The raw input text is the Region value (DD29). */
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly inputRef?: Ref<HTMLInputElement>;
  readonly errorId?: string;
  readonly errorMessage?: string;
}

/** Editable combobox with list autocomplete (Requirement 40.1 to 40.7). Focus stays on the input. */
export function RegionCombobox({
  id,
  value,
  onChange,
  inputRef,
  errorId,
  errorMessage,
}: RegionComboboxProps) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState<number | null>(null);
  const visible = useMemo(() => rankRegions(value, REGION_LIST), [value]);
  const expanded = open && visible.length > 0;
  const noMatch = open && value.trim() !== "" && visible.length === 0;

  const popup = useListboxPopup({
    open: expanded,
    highlight,
    onClose: () => {
      setOpen(false);
      setHighlight(null);
    },
  });

  function choose(option: RegionOption): void {
    onChange(option.label);
    setOpen(false);
    setHighlight(null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Home" || event.key === "End") return;
    const result = reduceRegionKey({ text: value, open: expanded, highlight }, visible, event.key);
    if (result.preventDefault) event.preventDefault();
    if (result.choose !== null) {
      choose(result.choose);
      return;
    }
    setOpen(result.state.open);
    setHighlight(result.state.highlight);
  }

  const invalid = errorMessage !== undefined;
  const announcement = expanded
    ? `${visible.length} ${visible.length === 1 ? "region" : "regions"} available`
    : "";

  return (
    <div className="discover-field">
      <label htmlFor={id}>Region</label>
      <div className="combobox" ref={popup.containerRef} onBlur={popup.onBlur}>
        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          autoComplete="off"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={popup.listboxId}
          aria-activedescendant={
            expanded && highlight !== null ? popup.optionId(highlight) : undefined
          }
          aria-required="true"
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? errorId : undefined}
          placeholder={DISCOVER_PLACEHOLDERS.region}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
            setOpen(true);
            setHighlight(null);
          }}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          tabIndex={-1}
          className="combobox-chevron"
          aria-label="Show regions"
          onMouseDown={popup.onMouseDown}
          onClick={() => {
            setOpen((current) => !current);
            setHighlight(null);
          }}
        >
          <Icon id="chevron-down" size={18} />
        </button>
        {expanded ? (
          <ul
            id={popup.listboxId}
            role="listbox"
            aria-label="Regions"
            className="combobox-popup"
            onMouseDown={popup.onMouseDown}
          >
            {visible.map((option, index) => (
              <li
                key={option.id}
                id={popup.optionId(index)}
                role="option"
                aria-selected={option.label === value}
                className="combobox-option"
                data-highlighted={highlight === index ? "true" : undefined}
                onClick={() => choose(option)}
              >
                {option.label}
              </li>
            ))}
          </ul>
        ) : null}
        {noMatch ? (
          <div role="status" className="combobox-status">
            {NO_REGION_MATCH_MESSAGE}
          </div>
        ) : null}
      </div>
      <LiveRegion message={announcement} className="discover-live" />
      {invalid ? <p id={errorId}>{errorMessage}</p> : null}
    </div>
  );
}
