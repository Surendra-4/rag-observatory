import { icon } from "./icon";

export const SearchIcon = icon(<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.6-3.6" /></>);
export const ArrowUpIcon = icon(<path d="M12 19V5M5 12l7-7 7 7" />);
/** Points along the line of text, so it turns round where that runs from the right. */
export const ArrowRightIcon = icon(<path d="M5 12h14M12 5l7 7-7 7" />, "rtl:-scale-x-100");
export const CopyIcon = icon(<><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></>);
export const PeopleIcon = icon(<><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.2a6.5 6.5 0 0 1 3.5 5.8" /></>);
export const GaugeIcon = icon(<><path d="M12 14 15.5 9.5" /><path d="M3.3 19a10 10 0 1 1 17.4 0" /></>);
export const PlusIcon = icon(<path d="M12 5v14M5 12h14" />);
export const MinusIcon = icon(<path d="M5 12h14" />);
export const SparkIcon = icon(<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18" />);
export const FileIcon = icon(<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h5" />);
export const StopIcon = icon(<rect x="6" y="6" width="12" height="12" rx="2" />);
export const RefreshIcon = icon(<path d="M20 4.5v6h-6M4 19.5v-6h6M5.5 9A7.5 7.5 0 0 1 18 6.5l2 4M18.5 15A7.5 7.5 0 0 1 6 17.5l-2-4" />);
export const SunIcon = icon(<><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>);
export const MoonIcon = icon(<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />);
export const SystemIcon = icon(<><rect x="2" y="4" width="20" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></>);
export const CheckIcon = icon(<path d="M20 6 9 17l-5-5" />);
export const CloseIcon = icon(<path d="M18 6 6 18M6 6l12 12" />);
/** An exclamation mark on its own, for a round badge. */
export const AlertIcon = icon(<path d="M12 5v8.5M12 18.5v.01" strokeWidth={3} />);
export const InfoIcon = icon(<><circle cx="12" cy="12" r="9" /><path d="M12 11v5.5M12 7.5v.01" /></>);
export const ChevronIcon = icon(<path d="m6 9 6 6 6-6" />);
/** Beside the name of a table column that can be sorted: both ways, or the way it is sorted now. */
export const SortIcon = icon(<path d="m8 9 4-4 4 4M8 15l4 4 4-4" />);
export const SortUpIcon = icon(<path d="M12 19V5M6 11l6-6 6 6" />);
export const SortDownIcon = icon(<path d="M12 5v14M6 13l6 6 6-6" />);
export const LockIcon = icon(<><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>);
export const TrashIcon = icon(<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />);
/** What there is, line by line: the contents of a page. */
export const ListIcon = icon(<path d="M4 6h16M4 12h16M4 18h10" />);
/** Something went wrong. */
export const ProblemIcon = icon(<><circle cx="12" cy="12" r="9" /><path d="M12 7v6M12 16.5v.01" /></>);
/** Something to take care with. */
export const WarningIcon = icon(<path d="M12 3.5 21.5 20h-19zM12 10v4.5M12 17.2v.01" />);
