// 031 B8：档位/规模风险警示文案（自 DiscoveryView.vue 原样抽出，逻辑零改动）。
//
// 024 的档位/规模风险警示（黄色警示区数据源）：
// - 极限警告：仅极限档；
// - 大任务警告：任何档位，按新口径总页数 >30（scopePreview 未确认时为 false）。
// 警示并入「当前模式」说明行内，不占独立警告框。

import { computed, type Ref } from "vue";
import type { ExecutionSelection, FrozenSearchScope } from "../types";

export function useModeWarnings(
  executionSelection: Ref<ExecutionSelection>,
  scopePreview: Ref<FrozenSearchScope | null>,
  // B096 V3 SC-011：「全部」模式传两轨合计页数；单平台保持读当前槽位。
  parallelTotalPages?: Ref<number>,
) {
  const extremeWarning = computed(() => executionSelection.value === "extreme");
  const plannedPages = computed(() => {
    if (parallelTotalPages && parallelTotalPages.value > 0) return parallelTotalPages.value;
    return scopePreview.value?.planned_pages ?? 0;
  });
  const largeTaskWarning = computed(() => Boolean(plannedPages.value && plannedPages.value > 30));
  const modeWarnings = computed(() => {
    const list: string[] = [];
    if (extremeWarning.value) list.push("有概率限流");
    if (largeTaskWarning.value) list.push("任务规模过大可能封号");
    return list;
  });
  return modeWarnings;
}
