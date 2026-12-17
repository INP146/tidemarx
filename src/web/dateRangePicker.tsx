// 日期范围选择器（概览、变化页），照 X 账号分析页的那个：上面开始、结束两个框（点哪个，下一下就改哪头），
// 中间上一月、年月菜单、下一月，下面一个月的日历，选中的两头是实心圆，中间连成一条淡色的带，带在一行的两头淡出。
// 日历网格（键盘操作、读屏标注、周的排法）用 react-day-picker，弹出层和年月菜单用 Base UI，样式在 styles.css 的 .x-date-*。
import { Popover } from "@base-ui/react/popover";
import { Select } from "@base-ui/react/select";
import { createContext, useContext, useState } from "react";
import { DayPicker, useDayPicker, type MonthCaptionProps } from "react-day-picker";
import { zhCN } from "react-day-picker/locale";
import { FiCalendar, FiCheck, FiChevronDown, FiChevronLeft, FiChevronRight } from "react-icons/fi";
import type { DateRange } from "./overviewData";
import { zoned } from "./timeZone";

type Edge = "from" | "to";

// 日历里的 Date 只用来表示“哪一天”：`YYYY-MM-DD`（已经是按全站时区算出的日子）和浏览器本地零点的 Date 互相转换，
// 格式化时也不带时区，显示出来的就是这个日子本身。不要拿这些 Date 当时刻用。
/** `YYYY-MM-DD` 转成表示这一天的 Date。 */
const toDate = (day: string) => {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  return new Date(year, month - 1, date);
};
/** 表示某一天的 Date 转回 `YYYY-MM-DD`。 */
const toDay = (date: Date) =>
  `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const monthStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), 1);
const monthKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}`;
const monthLabel = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long" });
const fieldDay = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" });
const fieldDayWithYear = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric" });
/** 能翻到的第一个月和最后一个月。没交给 DayPicker 的 startMonth、endMonth：那样范围外的相邻日子会被藏起来，X 是照常显示成灰的。 */
const MonthBounds = createContext<{ first: Date; last: Date } | null>(null);
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"] as const;

/**
 * bounds 是有快照的第一天和最后一天，只能在这里面选。value 是现在图表的范围（打开时从它开始改）。
 * 每点一下就通过 onChange 生效（同 X，没有“应用”按钮）；点完结束日期就关上。
 */
export function DateRangePicker(props: {
  bounds: DateRange;
  value: DateRange;
  active: boolean;
  onChange: (range: DateRange) => void;
  /** 按钮的样式：概览里是工具栏的圆角按钮（默认），变化页里是和筛选、排列方式一样的图标按钮。 */
  triggerClassName?: string;
}) {
  const { bounds, value, onChange } = props;
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Edge>("from");
  const [month, setMonth] = useState(() => monthStart(toDate(value.from)));
  const from = toDate(value.from);
  const to = toDate(value.to);

  const edit = (edge: Edge) => {
    setEditing(edge);
    setMonth(monthStart(edge === "from" ? from : to));
  };

  const pick = (date: Date) => {
    const day = toDay(date);
    if (editing === "from") {
      onChange({ from: day, to: day > value.to ? day : value.to });
      setEditing("to");
    } else if (day < value.from) {
      // 结束早于开始：当成新的开始，接着选结束。
      onChange({ from: day, to: day });
    } else {
      onChange({ from: value.from, to: day });
      setOpen(false);
    }
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setEditing("from");
          setMonth(monthStart(from));
        }
      }}
    >
      <Popover.Trigger
        className={`${props.triggerClassName ?? "x-pill x-overview-tool"}${props.active ? " is-active" : ""}`}
        aria-label="选择日期范围"
        title={`${value.from} – ${value.to}`}
      >
        <FiCalendar aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="x-date-positioner" side="bottom" align="start" sideOffset={8} collisionPadding={16}>
          <Popover.Popup className="x-date-popup" aria-label="日期范围">
            <div className="x-date-fields">
              {(["from", "to"] as const).map((edge) => {
                const date = edge === "from" ? from : to;
                const format = date.getFullYear() === zoned(Date.now()).getFullYear() ? fieldDay : fieldDayWithYear;
                return (
                  <button key={edge} type="button" className="x-date-field" aria-pressed={editing === edge} onClick={() => edit(edge)}>
                    <span>{edge === "from" ? "开始日期" : "结束日期"}</span>
                    <strong>{format.format(date)}</strong>
                  </button>
                );
              })}
            </div>
            <MonthBounds.Provider value={{ first: monthStart(toDate(bounds.from)), last: monthStart(toDate(bounds.to)) }}>
            <DayPicker
              className="x-date-calendar"
              mode="range"
              selected={{ from, to }}
              onSelect={(_, date) => pick(date)}
              month={month}
              onMonthChange={setMonth}
              disabled={[{ before: toDate(bounds.from) }, { after: toDate(bounds.to) }]}
              locale={zhCN}
              weekStartsOn={1}
              showOutsideDays
              hideNavigation
              formatters={{ formatWeekdayName: (date) => WEEKDAYS[date.getDay()] ?? "" }}
              components={{ MonthCaption }}
            />
            </MonthBounds.Provider>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** 上一月、年月菜单（能去的月份都在里面，新的在上）、下一月。 */
function MonthCaption({ calendarMonth }: MonthCaptionProps) {
  const { goToMonth } = useDayPicker();
  const bounds = useContext(MonthBounds);
  const current = calendarMonth.date;
  const shift = (by: number) => new Date(current.getFullYear(), current.getMonth() + by, 1);
  const previousMonth = bounds && shift(-1) >= bounds.first ? shift(-1) : undefined;
  const nextMonth = bounds && shift(1) <= bounds.last ? shift(1) : undefined;
  const months: Date[] = [];
  for (let m = bounds?.last; bounds && m && m >= bounds.first; m = new Date(m.getFullYear(), m.getMonth() - 1, 1)) {
    months.push(m);
  }
  const items = months.map((m) => ({ value: monthKey(m), label: monthLabel.format(m) }));
  return (
    <div className="x-date-caption">
      <button type="button" className="x-date-nav" aria-label="上个月" disabled={!previousMonth} onClick={() => previousMonth && goToMonth(previousMonth)}>
        <FiChevronLeft aria-hidden />
      </button>
      <Select.Root
        items={items}
        value={monthKey(current)}
        onValueChange={(key) => {
          const target = months.find((m) => monthKey(m) === key);
          if (target) goToMonth(target);
        }}
        modal={false}
      >
        <Select.Trigger className="x-date-month" aria-label={monthLabel.format(current)}>
          <Select.Value />
          <FiChevronDown aria-hidden />
        </Select.Trigger>
        <Select.Portal>
          <Select.Positioner className="x-overview-select-positioner" align="center" sideOffset={6} alignItemWithTrigger={false}>
            <Select.Popup className="x-overview-select-popup x-date-month-popup" aria-label="选择月份">
              <Select.List className="x-overview-select-list">
                {items.map((item) => (
                  <Select.Item key={item.value} value={item.value} className="x-overview-select-item">
                    <Select.ItemText>{item.label}</Select.ItemText>
                    <Select.ItemIndicator className="x-overview-select-indicator"><FiCheck aria-hidden /></Select.ItemIndicator>
                  </Select.Item>
                ))}
              </Select.List>
            </Select.Popup>
          </Select.Positioner>
        </Select.Portal>
      </Select.Root>
      <button type="button" className="x-date-nav" aria-label="下个月" disabled={!nextMonth} onClick={() => nextMonth && goToMonth(nextMonth)}>
        <FiChevronRight aria-hidden />
      </button>
    </div>
  );
}
