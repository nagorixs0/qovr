import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";

export interface MenuAction {
  label?: string;
  shortcut?: string;
  onSelect?: () => void;
  disabled?: boolean;
  separator?: boolean;
  checked?: boolean;
}

export interface MenuDef {
  label: string;
  items: MenuAction[];
}

export function MenuBar({ menus }: { menus: MenuDef[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="menubar" ref={rootRef}>
      {menus.map((menu) => {
        const expanded = open === menu.label;
        return (
          <div className="menu-root" key={menu.label}>
            <button
              type="button"
              className={`menu-trigger ${expanded ? "open" : ""}`}
              aria-haspopup="menu"
              aria-expanded={expanded}
              onClick={() => setOpen(expanded ? null : menu.label)}
              onMouseEnter={() => {
                if (open) setOpen(menu.label);
              }}
            >
              {menu.label}
            </button>

            {expanded && (
              <div className="menu-dropdown" role="menu" aria-label={menu.label}>
                {menu.items.map((item, index) =>
                  item.separator ? (
                    <div className="menu-separator" key={`sep-${index}`} role="separator" />
                  ) : (
                    <button
                      key={item.label}
                      type="button"
                      role="menuitem"
                      className="menu-item"
                      disabled={item.disabled}
                      onClick={() => {
                        setOpen(null);
                        item.onSelect?.();
                      }}
                    >
                      <span className="menu-check">
                        {item.checked ? <Icon name="check" size={13} /> : null}
                      </span>
                      <span className="menu-label">{item.label}</span>
                      {item.shortcut && <kbd>{item.shortcut}</kbd>}
                    </button>
                  ),
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
