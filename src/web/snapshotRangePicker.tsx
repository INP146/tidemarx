// 变化页的“两次快照之间”选择器：起点、终点各一个下拉框，列出全部快照（新的在上）。只看终点相对起点的变化，
// 中间隔着别的快照时就是中间每个区间叠在一起（intervalsBetween）。外观和日期范围选择器一样（.x-date-popup、.x-date-field），
// 弹出层和下拉框用 Base UI。
import { Popover } from "@base-ui/react/popover";
import { Select } from "@base-ui/react/select";
import { FiCheck, FiChevronDown } from "react-icons/fi";
import { LuGitCompareArrows } from "react-icons/lu";
import type { SnapshotChanges } from "../shared/api";
import { formatTime } from "./format";

export interface SnapshotPair {
  /** 起点（较早的）快照。 */
  from: number;
  /** 终点（较晚的）快照。 */
  to: number;
}

type Edge = keyof SnapshotPair;

/**
 * snapshots 从新到旧。value 为空时（还没选）框里先显示最近两次快照，改了任何一头才生效。每改一下就通过 onChange 生效，
 * 不用“应用”。两头都几乎随便选：选到和另一头冲突（终点不晚于起点）时，另一头挪到紧挨着的那次快照。
 * 只有终点不能选最早一次、起点不能选最新一次（另一头没处挪）。
 */
export function SnapshotRangePicker(props: {
  snapshots: readonly SnapshotChanges[];
  value: SnapshotPair | undefined;
  onChange: (pair: SnapshotPair) => void;
  triggerClassName: string;
}) {
  const { snapshots, onChange } = props;
  const latest = snapshots[0];
  const previous = snapshots[1];
  if (!latest || !previous) {
    return (
      <button type="button" className={props.triggerClassName} aria-label="对比两次快照" title="至少需要两次快照" disabled>
        <LuGitCompareArrows aria-hidden />
      </button>
    );
  }
  const value = props.value ?? { from: previous.snapshotId, to: latest.snapshotId };
  const index = new Map(snapshots.map((s, i) => [s.snapshotId, i]));
  const items = snapshots.map((s) => ({ value: String(s.snapshotId), label: formatTime(s.takenAt) }));
  const last = snapshots.length - 1;
  const allowed = (edge: Edge, id: number) => (edge === "from" ? index.get(id) !== 0 : index.get(id) !== last);
  /** 换掉一头；新的一头越过了另一头时，另一头挪到紧挨着它的那次（从新到旧排，下标越大越早）。 */
  const pick = (edge: Edge, id: number) => {
    const i = index.get(id)!;
    if (edge === "to") {
      const from = index.get(value.from)! > i ? value.from : snapshots[i + 1]!.snapshotId;
      onChange({ from, to: id });
    } else {
      const to = index.get(value.to)! < i ? value.to : snapshots[i - 1]!.snapshotId;
      onChange({ from: id, to });
    }
  };

  return (
    <Popover.Root>
      <Popover.Trigger
        className={`${props.triggerClassName}${props.value ? " is-active" : ""}`}
        aria-label="对比两次快照"
        title="对比两次快照"
      >
        <LuGitCompareArrows aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="x-date-positioner" side="bottom" align="end" sideOffset={8} collisionPadding={16}>
          <Popover.Popup className="x-date-popup" aria-label="对比两次快照">
            <div className="x-snapshot-fields">
              {(["to", "from"] as const).map((edge) => (
                <Select.Root
                  key={edge}
                  items={items}
                  value={String(value[edge])}
                  onValueChange={(next) => next !== null && pick(edge, Number(next))}
                  modal={false}
                >
                  <Select.Trigger className="x-date-field x-snapshot-field">
                    <span>{edge === "to" ? "这次快照" : "相对于"}</span>
                    <strong>
                      <Select.Value />
                    </strong>
                    <FiChevronDown aria-hidden />
                  </Select.Trigger>
                  <Select.Portal>
                    <Select.Positioner className="x-overview-select-positioner" align="start" sideOffset={6} alignItemWithTrigger={false}>
                      <Select.Popup className="x-overview-select-popup x-date-month-popup" aria-label={edge === "to" ? "选择这次快照" : "选择对比的快照"}>
                        <Select.List className="x-overview-select-list">
                          {items.map((item) => (
                            <Select.Item
                              key={item.value}
                              value={item.value}
                              disabled={!allowed(edge, Number(item.value))}
                              className="x-overview-select-item"
                            >
                              <Select.ItemText>{item.label}</Select.ItemText>
                              <Select.ItemIndicator className="x-overview-select-indicator">
                                <FiCheck aria-hidden />
                              </Select.ItemIndicator>
                            </Select.Item>
                          ))}
                        </Select.List>
                      </Select.Popup>
                    </Select.Positioner>
                  </Select.Portal>
                </Select.Root>
              ))}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
