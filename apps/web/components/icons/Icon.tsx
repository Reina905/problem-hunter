import {
  ArrowRight,
  BadgeCheck,
  Check,
  ChevronDown,
  Circle,
  CircleCheck,
  CircleCheckBig,
  CircleDashed,
  CircleDot,
  CircleHelp,
  ClipboardCheck,
  Code,
  ExternalLink,
  Eye,
  EyeOff,
  FileSearch,
  Gauge,
  Inbox,
  Lightbulb,
  LoaderCircle,
  LogIn,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  OctagonX,
  Puzzle,
  Scale,
  Search,
  ShieldCheck,
  SquareX,
  Store,
  Sun,
  Telescope,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";

/**
 * Every interface icon comes from `lucide-react` through this one module, by a
 * stable identifier (Requirement 45). Each identifier maps to a distinct icon.
 * No brand logo is used.
 */
export const ICON_COMPONENTS = Object.freeze({
  "check-circle": CircleCheck,
  "speech-bubble": MessageSquare,
  gauge: Gauge,
  "question-mark": CircleHelp,
  "seal-check": BadgeCheck,
  "circle-half": CircleDot,
  "circle-dashed": CircleDashed,
  "octagon-cross": OctagonX,
  magnifier: Search,
  ring: Circle,
  "ring-partial": LoaderCircle,
  "check-filled": CircleCheckBig,
  "cross-square": SquareX,
  menu: Menu,
  close: X,
  sun: Sun,
  moon: Moon,
  "sign-in": LogIn,
  "sign-out": LogOut,
  "chevron-down": ChevronDown,
  "external-link": ExternalLink,
  code: Code,
  check: Check,
  "arrow-right": ArrowRight,
  inbox: Inbox,
  "file-search": FileSearch,
  eye: Eye,
  "eye-off": EyeOff,
  "stage-audience": Users,
  "stage-discovery": Telescope,
  "stage-validation": ShieldCheck,
  "stage-market": Store,
  "stage-gaps": Puzzle,
  "stage-opportunity": Lightbulb,
  "stage-evaluation": Scale,
  "stage-audit": ClipboardCheck,
} satisfies Record<string, LucideIcon>);

export type IconId = keyof typeof ICON_COMPONENTS;

export const ICON_IDS = Object.freeze(Object.keys(ICON_COMPONENTS)) as readonly IconId[];

export interface IconProps {
  readonly id: IconId;
  /** Pixel size of both sides. Defaults to 20. */
  readonly size?: number;
  readonly className?: string;
  /**
   * Accessible name for an icon that stands alone. Without it the icon is
   * decorative and hidden from assistive technology.
   */
  readonly title?: string;
}

export function Icon({ id, size = 20, className, title }: IconProps) {
  const Glyph = ICON_COMPONENTS[id];
  const decorative = title === undefined;
  return (
    <Glyph
      size={size}
      strokeWidth={1.75}
      stroke="currentColor"
      className={className}
      data-icon={id}
      {...(decorative
        ? { "aria-hidden": true, focusable: false }
        : { role: "img", "aria-label": title })}
    />
  );
}
