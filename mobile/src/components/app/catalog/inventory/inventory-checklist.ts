// The mobile source defines the variants and states covered by the inventory.
export const INVENTORY_SAMPLE_IDS: readonly string[] = [
  "button/ui-button/default/default/rest", // button.tsx:13, :35
  "button/ui-button/default/default/disabled", // button.tsx:13, :35; :8 disabled
  "button/ui-button/default/default/loading", // button.tsx:13, :35; :113–116 loading
  "button/ui-button/default/md/rest", // button.tsx:13, :37
  "button/ui-button/default/md/disabled", // button.tsx:13, :37; :8 disabled
  "button/ui-button/default/md/loading", // button.tsx:13, :37; :113–116 loading
  "button/ui-button/default/sm/rest", // button.tsx:13, :36
  "button/ui-button/default/sm/disabled", // button.tsx:13, :36; :8 disabled
  "button/ui-button/default/sm/loading", // button.tsx:13, :36; :113–116 loading
  "button/ui-button/default/lg/rest", // button.tsx:13, :38
  "button/ui-button/default/lg/disabled", // button.tsx:13, :38; :8 disabled
  "button/ui-button/default/lg/loading", // button.tsx:13, :38; :113–116 loading
  "button/ui-button/default/icon/rest", // button.tsx:13, :39
  "button/ui-button/default/icon/disabled", // button.tsx:13, :39; :8 disabled
  "button/ui-button/default/icon/loading", // button.tsx:13, :39; :113–116 loading
  "button/ui-button/destructive/default/rest", // button.tsx:15, :35
  "button/ui-button/destructive/default/disabled", // button.tsx:15, :35; :8 disabled
  "button/ui-button/destructive/default/loading", // button.tsx:15, :35; :113–116 loading
  "button/ui-button/destructive/md/rest", // button.tsx:15, :37
  "button/ui-button/destructive/md/disabled", // button.tsx:15, :37; :8 disabled
  "button/ui-button/destructive/md/loading", // button.tsx:15, :37; :113–116 loading
  "button/ui-button/destructive/sm/rest", // button.tsx:15, :36
  "button/ui-button/destructive/sm/disabled", // button.tsx:15, :36; :8 disabled
  "button/ui-button/destructive/sm/loading", // button.tsx:15, :36; :113–116 loading
  "button/ui-button/destructive/lg/rest", // button.tsx:15, :38
  "button/ui-button/destructive/lg/disabled", // button.tsx:15, :38; :8 disabled
  "button/ui-button/destructive/lg/loading", // button.tsx:15, :38; :113–116 loading
  "button/ui-button/destructive/icon/rest", // button.tsx:15, :39
  "button/ui-button/destructive/icon/disabled", // button.tsx:15, :39; :8 disabled
  "button/ui-button/destructive/icon/loading", // button.tsx:15, :39; :113–116 loading
  "button/ui-button/outline/default/rest", // button.tsx:17, :35
  "button/ui-button/outline/default/disabled", // button.tsx:17, :35; :8 disabled
  "button/ui-button/outline/default/loading", // button.tsx:17, :35; :113–116 loading
  "button/ui-button/outline/md/rest", // button.tsx:17, :37
  "button/ui-button/outline/md/disabled", // button.tsx:17, :37; :8 disabled
  "button/ui-button/outline/md/loading", // button.tsx:17, :37; :113–116 loading
  "button/ui-button/outline/sm/rest", // button.tsx:17, :36
  "button/ui-button/outline/sm/disabled", // button.tsx:17, :36; :8 disabled
  "button/ui-button/outline/sm/loading", // button.tsx:17, :36; :113–116 loading
  "button/ui-button/outline/lg/rest", // button.tsx:17, :38
  "button/ui-button/outline/lg/disabled", // button.tsx:17, :38; :8 disabled
  "button/ui-button/outline/lg/loading", // button.tsx:17, :38; :113–116 loading
  "button/ui-button/outline/icon/rest", // button.tsx:17, :39
  "button/ui-button/outline/icon/disabled", // button.tsx:17, :39; :8 disabled
  "button/ui-button/outline/icon/loading", // button.tsx:17, :39; :113–116 loading
  "button/ui-button/neutral/default/rest", // button.tsx:19, :35
  "button/ui-button/neutral/default/disabled", // button.tsx:19, :35; :8 disabled
  "button/ui-button/neutral/default/loading", // button.tsx:19, :35; :113–116 loading
  "button/ui-button/neutral/md/rest", // button.tsx:19, :37
  "button/ui-button/neutral/md/disabled", // button.tsx:19, :37; :8 disabled
  "button/ui-button/neutral/md/loading", // button.tsx:19, :37; :113–116 loading
  "button/ui-button/neutral/sm/rest", // button.tsx:19, :36
  "button/ui-button/neutral/sm/disabled", // button.tsx:19, :36; :8 disabled
  "button/ui-button/neutral/sm/loading", // button.tsx:19, :36; :113–116 loading
  "button/ui-button/neutral/lg/rest", // button.tsx:19, :38
  "button/ui-button/neutral/lg/disabled", // button.tsx:19, :38; :8 disabled
  "button/ui-button/neutral/lg/loading", // button.tsx:19, :38; :113–116 loading
  "button/ui-button/neutral/icon/rest", // button.tsx:19, :39
  "button/ui-button/neutral/icon/disabled", // button.tsx:19, :39; :8 disabled
  "button/ui-button/neutral/icon/loading", // button.tsx:19, :39; :113–116 loading
  "button/ui-button/secondary/default/rest", // button.tsx:21, :35
  "button/ui-button/secondary/default/disabled", // button.tsx:21, :35; :8 disabled
  "button/ui-button/secondary/default/loading", // button.tsx:21, :35; :113–116 loading
  "button/ui-button/secondary/md/rest", // button.tsx:21, :37
  "button/ui-button/secondary/md/disabled", // button.tsx:21, :37; :8 disabled
  "button/ui-button/secondary/md/loading", // button.tsx:21, :37; :113–116 loading
  "button/ui-button/secondary/sm/rest", // button.tsx:21, :36
  "button/ui-button/secondary/sm/disabled", // button.tsx:21, :36; :8 disabled
  "button/ui-button/secondary/sm/loading", // button.tsx:21, :36; :113–116 loading
  "button/ui-button/secondary/lg/rest", // button.tsx:21, :38
  "button/ui-button/secondary/lg/disabled", // button.tsx:21, :38; :8 disabled
  "button/ui-button/secondary/lg/loading", // button.tsx:21, :38; :113–116 loading
  "button/ui-button/secondary/icon/rest", // button.tsx:21, :39
  "button/ui-button/secondary/icon/disabled", // button.tsx:21, :39; :8 disabled
  "button/ui-button/secondary/icon/loading", // button.tsx:21, :39; :113–116 loading
  "button/ui-button/ghost/default/rest", // button.tsx:22, :35
  "button/ui-button/ghost/default/disabled", // button.tsx:22, :35; :8 disabled
  "button/ui-button/ghost/default/loading", // button.tsx:22, :35; :113–116 loading
  "button/ui-button/ghost/md/rest", // button.tsx:22, :37
  "button/ui-button/ghost/md/disabled", // button.tsx:22, :37; :8 disabled
  "button/ui-button/ghost/md/loading", // button.tsx:22, :37; :113–116 loading
  "button/ui-button/ghost/sm/rest", // button.tsx:22, :36
  "button/ui-button/ghost/sm/disabled", // button.tsx:22, :36; :8 disabled
  "button/ui-button/ghost/sm/loading", // button.tsx:22, :36; :113–116 loading
  "button/ui-button/ghost/lg/rest", // button.tsx:22, :38
  "button/ui-button/ghost/lg/disabled", // button.tsx:22, :38; :8 disabled
  "button/ui-button/ghost/lg/loading", // button.tsx:22, :38; :113–116 loading
  "button/ui-button/ghost/icon/rest", // button.tsx:22, :39
  "button/ui-button/ghost/icon/disabled", // button.tsx:22, :39; :8 disabled
  "button/ui-button/ghost/icon/loading", // button.tsx:22, :39; :113–116 loading
  "button/ui-button/link/default/rest", // button.tsx:23, :35
  "button/ui-button/link/default/disabled", // button.tsx:23, :35; :8 disabled
  "button/ui-button/link/default/loading", // button.tsx:23, :35; :113–116 loading
  "button/ui-button/link/md/rest", // button.tsx:23, :37
  "button/ui-button/link/md/disabled", // button.tsx:23, :37; :8 disabled
  "button/ui-button/link/md/loading", // button.tsx:23, :37; :113–116 loading
  "button/ui-button/link/sm/rest", // button.tsx:23, :36
  "button/ui-button/link/sm/disabled", // button.tsx:23, :36; :8 disabled
  "button/ui-button/link/sm/loading", // button.tsx:23, :36; :113–116 loading
  "button/ui-button/link/lg/rest", // button.tsx:23, :38
  "button/ui-button/link/lg/disabled", // button.tsx:23, :38; :8 disabled
  "button/ui-button/link/lg/loading", // button.tsx:23, :38; :113–116 loading
  "button/ui-button/link/icon/rest", // button.tsx:23, :39
  "button/ui-button/link/icon/disabled", // button.tsx:23, :39; :8 disabled
  "button/ui-button/link/icon/loading", // button.tsx:23, :39; :113–116 loading
  "button/ui-button/kakao/default/rest", // button.tsx:25, :35
  "button/ui-button/kakao/default/disabled", // button.tsx:25, :35; :8 disabled
  "button/ui-button/kakao/default/loading", // button.tsx:25, :35; :113–116 loading
  "button/ui-button/kakao/md/rest", // button.tsx:25, :37
  "button/ui-button/kakao/md/disabled", // button.tsx:25, :37; :8 disabled
  "button/ui-button/kakao/md/loading", // button.tsx:25, :37; :113–116 loading
  "button/ui-button/kakao/sm/rest", // button.tsx:25, :36
  "button/ui-button/kakao/sm/disabled", // button.tsx:25, :36; :8 disabled
  "button/ui-button/kakao/sm/loading", // button.tsx:25, :36; :113–116 loading
  "button/ui-button/kakao/lg/rest", // button.tsx:25, :38
  "button/ui-button/kakao/lg/disabled", // button.tsx:25, :38; :8 disabled
  "button/ui-button/kakao/lg/loading", // button.tsx:25, :38; :113–116 loading
  "button/ui-button/kakao/icon/rest", // button.tsx:25, :39
  "button/ui-button/kakao/icon/disabled", // button.tsx:25, :39; :8 disabled
  "button/ui-button/kakao/icon/loading", // button.tsx:25, :39; :113–116 loading
  "button/ui-button/google/default/rest", // button.tsx:27, :35
  "button/ui-button/google/default/disabled", // button.tsx:27, :35; :8 disabled
  "button/ui-button/google/default/loading", // button.tsx:27, :35; :113–116 loading
  "button/ui-button/google/md/rest", // button.tsx:27, :37
  "button/ui-button/google/md/disabled", // button.tsx:27, :37; :8 disabled
  "button/ui-button/google/md/loading", // button.tsx:27, :37; :113–116 loading
  "button/ui-button/google/sm/rest", // button.tsx:27, :36
  "button/ui-button/google/sm/disabled", // button.tsx:27, :36; :8 disabled
  "button/ui-button/google/sm/loading", // button.tsx:27, :36; :113–116 loading
  "button/ui-button/google/lg/rest", // button.tsx:27, :38
  "button/ui-button/google/lg/disabled", // button.tsx:27, :38; :8 disabled
  "button/ui-button/google/lg/loading", // button.tsx:27, :38; :113–116 loading
  "button/ui-button/google/icon/rest", // button.tsx:27, :39
  "button/ui-button/google/icon/disabled", // button.tsx:27, :39; :8 disabled
  "button/ui-button/google/icon/loading", // button.tsx:27, :39; :113–116 loading
  "button/ui-button/v3/default/rest", // button.tsx:28, :35
  "button/ui-button/v3/default/disabled", // button.tsx:28, :35; :8 disabled
  "button/ui-button/v3/default/loading", // button.tsx:28, :35; :113–116 loading
  "button/ui-button/v3/md/rest", // button.tsx:28, :37
  "button/ui-button/v3/md/disabled", // button.tsx:28, :37; :8 disabled
  "button/ui-button/v3/md/loading", // button.tsx:28, :37; :113–116 loading
  "button/ui-button/v3/sm/rest", // button.tsx:28, :36
  "button/ui-button/v3/sm/disabled", // button.tsx:28, :36; :8 disabled
  "button/ui-button/v3/sm/loading", // button.tsx:28, :36; :113–116 loading
  "button/ui-button/v3/lg/rest", // button.tsx:28, :38
  "button/ui-button/v3/lg/disabled", // button.tsx:28, :38; :8 disabled
  "button/ui-button/v3/lg/loading", // button.tsx:28, :38; :113–116 loading
  "button/ui-button/v3/icon/rest", // button.tsx:28, :39
  "button/ui-button/v3/icon/disabled", // button.tsx:28, :39; :8 disabled
  "button/ui-button/v3/icon/loading", // button.tsx:28, :39; :113–116 loading
  "button/ui-button/v3-soft/default/rest", // button.tsx:30, :35
  "button/ui-button/v3-soft/default/disabled", // button.tsx:30, :35; :8 disabled
  "button/ui-button/v3-soft/default/loading", // button.tsx:30, :35; :113–116 loading
  "button/ui-button/v3-soft/md/rest", // button.tsx:30, :37
  "button/ui-button/v3-soft/md/disabled", // button.tsx:30, :37; :8 disabled
  "button/ui-button/v3-soft/md/loading", // button.tsx:30, :37; :113–116 loading
  "button/ui-button/v3-soft/sm/rest", // button.tsx:30, :36
  "button/ui-button/v3-soft/sm/disabled", // button.tsx:30, :36; :8 disabled
  "button/ui-button/v3-soft/sm/loading", // button.tsx:30, :36; :113–116 loading
  "button/ui-button/v3-soft/lg/rest", // button.tsx:30, :38
  "button/ui-button/v3-soft/lg/disabled", // button.tsx:30, :38; :8 disabled
  "button/ui-button/v3-soft/lg/loading", // button.tsx:30, :38; :113–116 loading
  "button/ui-button/v3-soft/icon/rest", // button.tsx:30, :39
  "button/ui-button/v3-soft/icon/disabled", // button.tsx:30, :39; :8 disabled
  "button/ui-button/v3-soft/icon/loading", // button.tsx:30, :39; :113–116 loading
  "button/ui-button/v3-outline/default/rest", // button.tsx:32, :35
  "button/ui-button/v3-outline/default/disabled", // button.tsx:32, :35; :8 disabled
  "button/ui-button/v3-outline/default/loading", // button.tsx:32, :35; :113–116 loading
  "button/ui-button/v3-outline/md/rest", // button.tsx:32, :37
  "button/ui-button/v3-outline/md/disabled", // button.tsx:32, :37; :8 disabled
  "button/ui-button/v3-outline/md/loading", // button.tsx:32, :37; :113–116 loading
  "button/ui-button/v3-outline/sm/rest", // button.tsx:32, :36
  "button/ui-button/v3-outline/sm/disabled", // button.tsx:32, :36; :8 disabled
  "button/ui-button/v3-outline/sm/loading", // button.tsx:32, :36; :113–116 loading
  "button/ui-button/v3-outline/lg/rest", // button.tsx:32, :38
  "button/ui-button/v3-outline/lg/disabled", // button.tsx:32, :38; :8 disabled
  "button/ui-button/v3-outline/lg/loading", // button.tsx:32, :38; :113–116 loading
  "button/ui-button/v3-outline/icon/rest", // button.tsx:32, :39
  "button/ui-button/v3-outline/icon/disabled", // button.tsx:32, :39; :8 disabled
  "button/ui-button/v3-outline/icon/loading", // button.tsx:32, :39; :113–116 loading
  "button/ui-button/v3.quarter/md/rest", // button.tsx:28, :37, :42
  "button/ui-button/v3.half/md/rest", // button.tsx:28, :37, :43
  "button/ui-button/v3.full/md/rest", // button.tsx:28, :37, :44
  "button/ui-button/link/default/as-child", // button.tsx:23, :35, :89–100 asChild

  "input/ui-input/default/-/empty", // input.tsx:13, :8 placeholder
  "input/ui-input/default/-/filled", // input.tsx:13, :43 props
  "input/ui-input/default/-/disabled", // input.tsx:13, :8 disabled
  "input/ui-input/default/-/error", // input.tsx:13, :40 error
  "input/ui-input/v3/-/empty", // input.tsx:15, :15 placeholder
  "input/ui-input/v3/-/filled", // input.tsx:15, :43 props
  "input/ui-input/v3/-/disabled", // input.tsx:15, :15 disabled
  "input/ui-input/v3/-/error", // input.tsx:15, :40 error
  "input/ui-input/v3-pill/-/empty", // input.tsx:17, :8 placeholder
  "input/ui-input/v3-pill/-/filled", // input.tsx:17, :43 props
  "input/ui-input/v3-pill/-/disabled", // input.tsx:17, :8 disabled
  "input/ui-input/v3-pill/-/error", // input.tsx:17, :40 error
  "input/v3-input/-/-/empty", // v3/Input.tsx:7; ui/input.tsx:15 placeholder
  "input/v3-input/-/-/filled", // v3/Input.tsx:7; ui/input.tsx:43 props
  "input/v3-input/-/-/disabled", // v3/Input.tsx:7; ui/input.tsx:15 disabled
  "input/v3-input/-/-/error", // v3/Input.tsx:7; ui/input.tsx:40 error
  "input/v3-input-field/-/-/empty", // InputField.tsx:38, :83; ui/input.tsx:15 placeholder
  "input/v3-input-field/-/-/filled", // InputField.tsx:38, :83; ui/input.tsx:43 props
  "input/v3-input-field/-/-/disabled", // InputField.tsx:38, :83; ui/input.tsx:15 disabled
  "input/v3-input-field/-/-/error", // InputField.tsx:35, :41, :74 error
  "input/v3-input-field/-/-/hint", // InputField.tsx:64, :68–74 muted message
  "input/ui-textarea/-/-/empty", // textarea.tsx:12 placeholder
  "input/ui-textarea/-/-/filled", // textarea.tsx:18 props
  "input/ui-textarea/-/-/disabled", // textarea.tsx:14 disabled
  "input/ui-select/-/default/empty", // select.tsx:40 placeholder
  "input/ui-select/-/default/selected", // select.tsx:40 size; :24 value, :126 selected item indicator
  "input/ui-select/-/default/disabled", // select.tsx:40 disabled
  "input/ui-select/-/default/error", // select.tsx:40 aria-invalid
  "input/ui-select/-/sm/empty", // select.tsx:40 placeholder
  "input/ui-select/-/sm/selected", // select.tsx:40 size; :24 value, :126 selected item indicator
  "input/ui-select/-/sm/disabled", // select.tsx:40 disabled
  "input/ui-select/-/sm/error", // select.tsx:40 aria-invalid
  "input/app-ui-form-native-select/-/-/empty", // form-section.tsx:96, :103–105 placeholder
  "input/app-ui-form-native-select/-/-/selected", // form-section.tsx:99–100 value
  "input/app-ui-form-native-select/-/-/disabled", // form-section.tsx:95 disabled
  "input/app-ui-form-native-select/-/-/no-icon", // form-section.tsx:124 hideIcon
  "input/ui-checkbox/-/-/unchecked", // checkbox.tsx:15 unchecked base
  "input/ui-checkbox/-/-/checked", // checkbox.tsx:18 checked
  "input/ui-checkbox/-/-/unchecked.disabled", // checkbox.tsx:15, :17 disabled
  "input/ui-checkbox/-/-/checked.disabled", // checkbox.tsx:17–18 checked and disabled
  "input/ui-checkbox/-/-/indeterminate", // checkbox.tsx:21, :23–27 Radix indicator
  "input/ui-switch/-/-/unchecked", // switch.tsx:19, :27 unchecked
  "input/ui-switch/-/-/checked", // switch.tsx:19, :27 checked
  "input/ui-switch/-/-/unchecked.disabled", // switch.tsx:19, :27 unchecked.disabled
  "input/ui-switch/-/-/checked.disabled", // switch.tsx:19, :27 checked.disabled

  "card/ui-card/default/-/rest", // card.tsx:7, :11, :29, :32
  "card/ui-card/v3/-/rest", // card.tsx:12, :33
  "card/v3-info-card/-/-/rest", // v3/InfoCard.tsx:21, :25
  "card/redesign-list-card/-/-/rest", // primitives.tsx:704–709, :716
  "card/redesign-list-card/-/-/action-loading", // primitives.tsx:726; ListCardHeader.tsx:40–46
  "card/redesign-list-card/-/-/action-disabled", // primitives.tsx:730; ListCardHeader.tsx:60
  "card/redesign-list-card/-/-/loading-more", // primitives.tsx:44, :48, :54–55, :708
  "card/redesign-info-card/-/-/rest", // detail-sheet.tsx:655 base
  "card/redesign-info-card/padded/-/rest", // detail-sheet.tsx:655 padded
  "card/redesign-info-card/-/-/loading", // detail-sheet.tsx:651, :680–681, :698–704 loading
  "card/v3-stat-mini/default/-/rest", // StatMini.tsx:111–113, :139 counter
  "card/v3-stat-mini/default.color-1/-/rest", // StatMini.tsx:24, :51 colorIndex
  "card/v3-stat-mini/default.color-2/-/rest", // StatMini.tsx:25, :51 colorIndex
  "card/v3-stat-mini/default.color-3/-/rest", // StatMini.tsx:26, :51 colorIndex
  "card/v3-stat-mini/default/-/loading", // StatMini.tsx:121, :124–125, :130–133 loading
  "card/v3-stat-mini/default/-/animated", // StatMini.tsx:52, :113–115 animationDelay
  "card/v3-stat-mini/compact/-/rest", // StatMini.tsx:54, :60–61 compact
  "card/v3-stat-mini/compact.primary/-/rest", // StatMini.tsx:30, :50, :85 primary tone
  "card/v3-stat-mini/compact.orange/-/rest", // StatMini.tsx:31, :50, :85 orange tone
  "card/v3-stat-mini/compact.green/-/rest", // StatMini.tsx:32, :50, :85 green tone
  "card/v3-stat-mini/compact.burgundy/-/urgent", // StatMini.tsx:33, :50, :85, :92 burgundy tone and urgent
  "card/v3-stat-mini/compact/-/loading", // StatMini.tsx:62, :66–77 compact loading
  "card/v3-quick-action-button/color-0/-/rest", // QuickActionButton.tsx:20, :75, :78
  "card/v3-quick-action-button/color-1/-/rest", // QuickActionButton.tsx:21, :75, :78
  "card/v3-quick-action-button/color-2/-/rest", // QuickActionButton.tsx:22, :75, :78
  "card/v3-quick-action-button/color-3/-/rest", // QuickActionButton.tsx:23, :75, :78
  "card/v3-quick-action-button/color-0/-/animated", // QuickActionButton.tsx:20, :47, :63, :67–68 animated
  "card/ui-alert/default/-/rest", // alert.tsx:11
  "card/ui-alert/destructive/-/rest", // alert.tsx:13
  "card/ui-alert/success/-/rest", // alert.tsx:15
  "card/ui-alert/warning/-/rest", // alert.tsx:17
  "card/ui-alert/info/-/rest", // alert.tsx:18
  "card/ui-alert/default/-/dismissible", // alert.tsx:11, :93–104 onClose
  "card/ui-alert/default/-/no-icon", // alert.tsx:11, :89 hideIcon

  "badge/app-ui-status-badge/neutral/default/rest", // app/ui/status-badge.tsx:13, :40
  "badge/app-ui-status-pill/neutral/default/rest", // app/ui/status-badge.tsx:13, :40, :77 alias
  "badge/app-ui-status-badge/neutral/sm/rest", // app/ui/status-badge.tsx:13, :39
  "badge/app-ui-status-pill/neutral/sm/rest", // app/ui/status-badge.tsx:13, :39, :77 alias
  "badge/app-ui-status-badge/neutral/lg/rest", // app/ui/status-badge.tsx:13, :41
  "badge/app-ui-status-pill/neutral/lg/rest", // app/ui/status-badge.tsx:13, :41, :77 alias
  "badge/app-ui-status-badge/primary/default/rest", // app/ui/status-badge.tsx:14, :40
  "badge/app-ui-status-pill/primary/default/rest", // app/ui/status-badge.tsx:14, :40, :77 alias
  "badge/app-ui-status-badge/primary/sm/rest", // app/ui/status-badge.tsx:14, :39
  "badge/app-ui-status-pill/primary/sm/rest", // app/ui/status-badge.tsx:14, :39, :77 alias
  "badge/app-ui-status-badge/primary/lg/rest", // app/ui/status-badge.tsx:14, :41
  "badge/app-ui-status-pill/primary/lg/rest", // app/ui/status-badge.tsx:14, :41, :77 alias
  "badge/app-ui-status-badge/info/default/rest", // app/ui/status-badge.tsx:15, :40
  "badge/app-ui-status-pill/info/default/rest", // app/ui/status-badge.tsx:15, :40, :77 alias
  "badge/app-ui-status-badge/info/sm/rest", // app/ui/status-badge.tsx:15, :39
  "badge/app-ui-status-pill/info/sm/rest", // app/ui/status-badge.tsx:15, :39, :77 alias
  "badge/app-ui-status-badge/info/lg/rest", // app/ui/status-badge.tsx:15, :41
  "badge/app-ui-status-pill/info/lg/rest", // app/ui/status-badge.tsx:15, :41, :77 alias
  "badge/app-ui-status-badge/success/default/rest", // app/ui/status-badge.tsx:16, :40
  "badge/app-ui-status-pill/success/default/rest", // app/ui/status-badge.tsx:16, :40, :77 alias
  "badge/app-ui-status-badge/success/sm/rest", // app/ui/status-badge.tsx:16, :39
  "badge/app-ui-status-pill/success/sm/rest", // app/ui/status-badge.tsx:16, :39, :77 alias
  "badge/app-ui-status-badge/success/lg/rest", // app/ui/status-badge.tsx:16, :41
  "badge/app-ui-status-pill/success/lg/rest", // app/ui/status-badge.tsx:16, :41, :77 alias
  "badge/app-ui-status-badge/warning/default/rest", // app/ui/status-badge.tsx:17, :40
  "badge/app-ui-status-pill/warning/default/rest", // app/ui/status-badge.tsx:17, :40, :77 alias
  "badge/app-ui-status-badge/warning/sm/rest", // app/ui/status-badge.tsx:17, :39
  "badge/app-ui-status-pill/warning/sm/rest", // app/ui/status-badge.tsx:17, :39, :77 alias
  "badge/app-ui-status-badge/warning/lg/rest", // app/ui/status-badge.tsx:17, :41
  "badge/app-ui-status-pill/warning/lg/rest", // app/ui/status-badge.tsx:17, :41, :77 alias
  "badge/app-ui-status-badge/danger/default/rest", // app/ui/status-badge.tsx:18, :40
  "badge/app-ui-status-pill/danger/default/rest", // app/ui/status-badge.tsx:18, :40, :77 alias
  "badge/app-ui-status-badge/danger/sm/rest", // app/ui/status-badge.tsx:18, :39
  "badge/app-ui-status-pill/danger/sm/rest", // app/ui/status-badge.tsx:18, :39, :77 alias
  "badge/app-ui-status-badge/danger/lg/rest", // app/ui/status-badge.tsx:18, :41
  "badge/app-ui-status-pill/danger/lg/rest", // app/ui/status-badge.tsx:18, :41, :77 alias
  "badge/app-ui-status-badge/rejected-by-reviewer/default/rest", // app/ui/status-badge.tsx:19, :40
  "badge/app-ui-status-pill/rejected-by-reviewer/default/rest", // app/ui/status-badge.tsx:19, :40, :77 alias
  "badge/app-ui-status-badge/rejected-by-reviewer/sm/rest", // app/ui/status-badge.tsx:19, :39
  "badge/app-ui-status-pill/rejected-by-reviewer/sm/rest", // app/ui/status-badge.tsx:19, :39, :77 alias
  "badge/app-ui-status-badge/rejected-by-reviewer/lg/rest", // app/ui/status-badge.tsx:19, :41
  "badge/app-ui-status-pill/rejected-by-reviewer/lg/rest", // app/ui/status-badge.tsx:19, :41, :77 alias
  "badge/app-ui-status-badge/amber/default/rest", // app/ui/status-badge.tsx:20, :40
  "badge/app-ui-status-pill/amber/default/rest", // app/ui/status-badge.tsx:20, :40, :77 alias
  "badge/app-ui-status-badge/amber/sm/rest", // app/ui/status-badge.tsx:20, :39
  "badge/app-ui-status-pill/amber/sm/rest", // app/ui/status-badge.tsx:20, :39, :77 alias
  "badge/app-ui-status-badge/amber/lg/rest", // app/ui/status-badge.tsx:20, :41
  "badge/app-ui-status-pill/amber/lg/rest", // app/ui/status-badge.tsx:20, :41, :77 alias
  "badge/app-ui-status-badge/outline/default/rest", // app/ui/status-badge.tsx:21, :40
  "badge/app-ui-status-pill/outline/default/rest", // app/ui/status-badge.tsx:21, :40, :77 alias
  "badge/app-ui-status-badge/outline/sm/rest", // app/ui/status-badge.tsx:21, :39
  "badge/app-ui-status-pill/outline/sm/rest", // app/ui/status-badge.tsx:21, :39, :77 alias
  "badge/app-ui-status-badge/outline/lg/rest", // app/ui/status-badge.tsx:21, :41
  "badge/app-ui-status-pill/outline/lg/rest", // app/ui/status-badge.tsx:21, :41, :77 alias
  "badge/app-ui-status-badge/waiting/default/rest", // app/ui/status-badge.tsx:23, :40
  "badge/app-ui-status-pill/waiting/default/rest", // app/ui/status-badge.tsx:23, :40, :77 alias
  "badge/app-ui-status-badge/waiting/sm/rest", // app/ui/status-badge.tsx:23, :39
  "badge/app-ui-status-pill/waiting/sm/rest", // app/ui/status-badge.tsx:23, :39, :77 alias
  "badge/app-ui-status-badge/waiting/lg/rest", // app/ui/status-badge.tsx:23, :41
  "badge/app-ui-status-pill/waiting/lg/rest", // app/ui/status-badge.tsx:23, :41, :77 alias
  "badge/app-ui-status-badge/in-progress/default/rest", // app/ui/status-badge.tsx:24, :40
  "badge/app-ui-status-pill/in-progress/default/rest", // app/ui/status-badge.tsx:24, :40, :77 alias
  "badge/app-ui-status-badge/in-progress/sm/rest", // app/ui/status-badge.tsx:24, :39
  "badge/app-ui-status-pill/in-progress/sm/rest", // app/ui/status-badge.tsx:24, :39, :77 alias
  "badge/app-ui-status-badge/in-progress/lg/rest", // app/ui/status-badge.tsx:24, :41
  "badge/app-ui-status-pill/in-progress/lg/rest", // app/ui/status-badge.tsx:24, :41, :77 alias
  "badge/app-ui-status-badge/completed/default/rest", // app/ui/status-badge.tsx:25, :40
  "badge/app-ui-status-pill/completed/default/rest", // app/ui/status-badge.tsx:25, :40, :77 alias
  "badge/app-ui-status-badge/completed/sm/rest", // app/ui/status-badge.tsx:25, :39
  "badge/app-ui-status-pill/completed/sm/rest", // app/ui/status-badge.tsx:25, :39, :77 alias
  "badge/app-ui-status-badge/completed/lg/rest", // app/ui/status-badge.tsx:25, :41
  "badge/app-ui-status-pill/completed/lg/rest", // app/ui/status-badge.tsx:25, :41, :77 alias
  "badge/app-ui-status-badge/cancelled/default/rest", // app/ui/status-badge.tsx:26, :40
  "badge/app-ui-status-pill/cancelled/default/rest", // app/ui/status-badge.tsx:26, :40, :77 alias
  "badge/app-ui-status-badge/cancelled/sm/rest", // app/ui/status-badge.tsx:26, :39
  "badge/app-ui-status-pill/cancelled/sm/rest", // app/ui/status-badge.tsx:26, :39, :77 alias
  "badge/app-ui-status-badge/cancelled/lg/rest", // app/ui/status-badge.tsx:26, :41
  "badge/app-ui-status-pill/cancelled/lg/rest", // app/ui/status-badge.tsx:26, :41, :77 alias
  "badge/app-ui-status-badge/replacement-requested/default/rest", // app/ui/status-badge.tsx:27, :40
  "badge/app-ui-status-pill/replacement-requested/default/rest", // app/ui/status-badge.tsx:27, :40, :77 alias
  "badge/app-ui-status-badge/replacement-requested/sm/rest", // app/ui/status-badge.tsx:27, :39
  "badge/app-ui-status-pill/replacement-requested/sm/rest", // app/ui/status-badge.tsx:27, :39, :77 alias
  "badge/app-ui-status-badge/replacement-requested/lg/rest", // app/ui/status-badge.tsx:27, :41
  "badge/app-ui-status-pill/replacement-requested/lg/rest", // app/ui/status-badge.tsx:27, :41, :77 alias
  "badge/app-ui-status-badge/doc-created/default/rest", // app/ui/status-badge.tsx:29, :40
  "badge/app-ui-status-pill/doc-created/default/rest", // app/ui/status-badge.tsx:29, :40, :77 alias
  "badge/app-ui-status-badge/doc-created/sm/rest", // app/ui/status-badge.tsx:29, :39
  "badge/app-ui-status-pill/doc-created/sm/rest", // app/ui/status-badge.tsx:29, :39, :77 alias
  "badge/app-ui-status-badge/doc-created/lg/rest", // app/ui/status-badge.tsx:29, :41
  "badge/app-ui-status-pill/doc-created/lg/rest", // app/ui/status-badge.tsx:29, :41, :77 alias
  "badge/app-ui-status-badge/doc-requested/default/rest", // app/ui/status-badge.tsx:30, :40
  "badge/app-ui-status-pill/doc-requested/default/rest", // app/ui/status-badge.tsx:30, :40, :77 alias
  "badge/app-ui-status-badge/doc-requested/sm/rest", // app/ui/status-badge.tsx:30, :39
  "badge/app-ui-status-pill/doc-requested/sm/rest", // app/ui/status-badge.tsx:30, :39, :77 alias
  "badge/app-ui-status-badge/doc-requested/lg/rest", // app/ui/status-badge.tsx:30, :41
  "badge/app-ui-status-pill/doc-requested/lg/rest", // app/ui/status-badge.tsx:30, :41, :77 alias
  "badge/app-ui-status-badge/doc-opened/default/rest", // app/ui/status-badge.tsx:31, :40
  "badge/app-ui-status-pill/doc-opened/default/rest", // app/ui/status-badge.tsx:31, :40, :77 alias
  "badge/app-ui-status-badge/doc-opened/sm/rest", // app/ui/status-badge.tsx:31, :39
  "badge/app-ui-status-pill/doc-opened/sm/rest", // app/ui/status-badge.tsx:31, :39, :77 alias
  "badge/app-ui-status-badge/doc-opened/lg/rest", // app/ui/status-badge.tsx:31, :41
  "badge/app-ui-status-pill/doc-opened/lg/rest", // app/ui/status-badge.tsx:31, :41, :77 alias
  "badge/app-ui-status-badge/doc-completed/default/rest", // app/ui/status-badge.tsx:32, :40
  "badge/app-ui-status-pill/doc-completed/default/rest", // app/ui/status-badge.tsx:32, :40, :77 alias
  "badge/app-ui-status-badge/doc-completed/sm/rest", // app/ui/status-badge.tsx:32, :39
  "badge/app-ui-status-pill/doc-completed/sm/rest", // app/ui/status-badge.tsx:32, :39, :77 alias
  "badge/app-ui-status-badge/doc-completed/lg/rest", // app/ui/status-badge.tsx:32, :41
  "badge/app-ui-status-pill/doc-completed/lg/rest", // app/ui/status-badge.tsx:32, :41, :77 alias
  "badge/app-ui-status-badge/doc-rejected/default/rest", // app/ui/status-badge.tsx:33, :40
  "badge/app-ui-status-pill/doc-rejected/default/rest", // app/ui/status-badge.tsx:33, :40, :77 alias
  "badge/app-ui-status-badge/doc-rejected/sm/rest", // app/ui/status-badge.tsx:33, :39
  "badge/app-ui-status-pill/doc-rejected/sm/rest", // app/ui/status-badge.tsx:33, :39, :77 alias
  "badge/app-ui-status-badge/doc-rejected/lg/rest", // app/ui/status-badge.tsx:33, :41
  "badge/app-ui-status-pill/doc-rejected/lg/rest", // app/ui/status-badge.tsx:33, :41, :77 alias
  "badge/app-ui-status-badge/doc-revoked/default/rest", // app/ui/status-badge.tsx:34, :40
  "badge/app-ui-status-pill/doc-revoked/default/rest", // app/ui/status-badge.tsx:34, :40, :77 alias
  "badge/app-ui-status-badge/doc-revoked/sm/rest", // app/ui/status-badge.tsx:34, :39
  "badge/app-ui-status-pill/doc-revoked/sm/rest", // app/ui/status-badge.tsx:34, :39, :77 alias
  "badge/app-ui-status-badge/doc-revoked/lg/rest", // app/ui/status-badge.tsx:34, :41
  "badge/app-ui-status-pill/doc-revoked/lg/rest", // app/ui/status-badge.tsx:34, :41, :77 alias
  "badge/app-ui-status-badge/doc-deleted/default/rest", // app/ui/status-badge.tsx:35, :40
  "badge/app-ui-status-pill/doc-deleted/default/rest", // app/ui/status-badge.tsx:35, :40, :77 alias
  "badge/app-ui-status-badge/doc-deleted/sm/rest", // app/ui/status-badge.tsx:35, :39
  "badge/app-ui-status-pill/doc-deleted/sm/rest", // app/ui/status-badge.tsx:35, :39, :77 alias
  "badge/app-ui-status-badge/doc-deleted/lg/rest", // app/ui/status-badge.tsx:35, :41
  "badge/app-ui-status-pill/doc-deleted/lg/rest", // app/ui/status-badge.tsx:35, :41, :77 alias
  "badge/app-ui-status-badge/default/default/rest", // app/ui/status-badge.tsx:36, :40
  "badge/app-ui-status-pill/default/default/rest", // app/ui/status-badge.tsx:36, :40, :77 alias
  "badge/app-ui-status-badge/default/sm/rest", // app/ui/status-badge.tsx:36, :39
  "badge/app-ui-status-pill/default/sm/rest", // app/ui/status-badge.tsx:36, :39, :77 alias
  "badge/app-ui-status-badge/default/lg/rest", // app/ui/status-badge.tsx:36, :41
  "badge/app-ui-status-pill/default/lg/rest", // app/ui/status-badge.tsx:36, :41, :77 alias
  "badge/v3-status-badge/active/sm/rest", // v3/StatusBadge.tsx:30–33; shared/src/tokens/status-badge.ts:30
  "badge/v3-status-badge/pre-booking/sm/rest", // v3/StatusBadge.tsx:30–33; shared/src/tokens/status-badge.ts:31
  "badge/v3-status-badge/pending/sm/rest", // v3/StatusBadge.tsx:30–33; shared/src/tokens/status-badge.ts:35
  "badge/v3-status-badge/review/sm/rest", // v3/StatusBadge.tsx:30–33; shared/src/tokens/status-badge.ts:36
  "badge/v3-status-badge/terminated/sm/rest", // v3/StatusBadge.tsx:30–33; shared/src/tokens/status-badge.ts:37
  "badge/v3-status-badge/expired/sm/rest", // v3/StatusBadge.tsx:30–33; shared/src/tokens/status-badge.ts:38
  "badge/v3-status-badge/completed/sm/rest", // v3/StatusBadge.tsx:30–33; shared/src/tokens/status-badge.ts:39
  "badge/v3-status-badge/signed/sm/rest", // v3/StatusBadge.tsx:30–33; shared/src/tokens/status-badge.ts:34
  "badge/v3-status-badge/breast-pump/sm/rest", // v3/StatusBadge.tsx:30–33; shared/src/tokens/status-badge.ts:42
  "badge/v3-status-badge/care-center/sm/rest", // v3/StatusBadge.tsx:30–33; shared/src/tokens/status-badge.ts:45
  "badge/v3-status-badge/rejected-by-reviewer/sm/rest", // v3/StatusBadge.tsx:23–26 special status
  "badge/redesign-badge/primary/sm/rest", // primitives.tsx:266, :418
  "badge/redesign-badge/green/sm/rest", // primitives.tsx:267, :418
  "badge/redesign-badge/burgundy/sm/rest", // primitives.tsx:268, :418
  "badge/redesign-badge/orange/sm/rest", // primitives.tsx:269, :418
  "badge/redesign-badge/muted/sm/rest", // primitives.tsx:270, :418
  "badge/app-ui-tag-pill/amber/default/rest", // tag-pill.tsx:12, :20
  "badge/app-ui-tag-pill/amber/sm/rest", // tag-pill.tsx:12, :21
  "badge/app-ui-tag-pill/amber/lg/rest", // tag-pill.tsx:12, :22
  "badge/app-ui-tag-pill/emerald/default/rest", // tag-pill.tsx:13, :20
  "badge/app-ui-tag-pill/emerald/sm/rest", // tag-pill.tsx:13, :21
  "badge/app-ui-tag-pill/emerald/lg/rest", // tag-pill.tsx:13, :22
  "badge/app-ui-tag-pill/sky/default/rest", // tag-pill.tsx:14, :20
  "badge/app-ui-tag-pill/sky/sm/rest", // tag-pill.tsx:14, :21
  "badge/app-ui-tag-pill/sky/lg/rest", // tag-pill.tsx:14, :22
  "badge/app-ui-tag-pill/cyan/default/rest", // tag-pill.tsx:15, :20
  "badge/app-ui-tag-pill/cyan/sm/rest", // tag-pill.tsx:15, :21
  "badge/app-ui-tag-pill/cyan/lg/rest", // tag-pill.tsx:15, :22
  "badge/app-ui-tag-pill/indigo/default/rest", // tag-pill.tsx:16, :20
  "badge/app-ui-tag-pill/indigo/sm/rest", // tag-pill.tsx:16, :21
  "badge/app-ui-tag-pill/indigo/lg/rest", // tag-pill.tsx:16, :22
  "badge/app-ui-tag-pill/neutral/default/rest", // tag-pill.tsx:17, :20
  "badge/app-ui-tag-pill/neutral/sm/rest", // tag-pill.tsx:17, :21
  "badge/app-ui-tag-pill/neutral/lg/rest", // tag-pill.tsx:17, :22
  "badge/ui-badge/default/-/rest", // badge.tsx:12
  "badge/ui-badge/secondary/-/rest", // badge.tsx:14
  "badge/ui-badge/destructive/-/rest", // badge.tsx:16
  "badge/ui-badge/outline/-/rest", // badge.tsx:18
  "badge/ui-badge/ghost/-/rest", // badge.tsx:19
  "badge/ui-badge/link/-/rest", // badge.tsx:20
  "badge/ui-badge/success/-/rest", // badge.tsx:23
  "badge/ui-badge/warning/-/rest", // badge.tsx:25
  "badge/ui-badge/info/-/rest", // badge.tsx:27
  "badge/ui-badge/v3/-/rest", // badge.tsx:28
  "badge/ui-badge/v3-active/-/rest", // badge.tsx:30
  "badge/ui-badge/v3-pending/-/rest", // badge.tsx:32
  "badge/ui-badge/v3-expired/-/rest", // badge.tsx:34
  "badge/ui-badge/v3-info/-/rest", // badge.tsx:36
  "badge/ui-badge/default/-/error", // badge.tsx:8 aria-invalid, :12
  "badge/ui-badge/link/-/as-child", // badge.tsx:20, :52 asChild
  "badge/app-ui-toggle-pill/-/-/left-selected", // toggle-pill.tsx:83, :87
  "badge/app-ui-toggle-pill/-/-/right-selected", // toggle-pill.tsx:97, :101
  "badge/app-ui-toggle-pill/-/-/left-selected.disabled", // toggle-pill.tsx:58, :85, :87
  "badge/app-ui-toggle-pill/full/-/left-selected", // toggle-pill.tsx:68 fullWidth, :87
  "badge/v3-filter-chips/-/-/rest", // FilterChips.tsx:19–21 active and inactive
  "badge/redesign-filter-pills/-/-/rest", // primitives.tsx:533–538 active and inactive
  "badge/redesign-filter-pills/-/-/loading", // primitives.tsx:513–526 skeleton

  "overlay/ui-dialog/-/-/rest", // dialog.tsx:19, :59–64 trigger and portal surface
  "overlay/app-ui-mobile-two-button-modal/-/-/rest", // MobileTwoButtonModal.tsx:88–101 controlled portal
  "toast/ui-toaster/default/-/title-only", // toaster.tsx:34, :122–129 optional description
  "toast/ui-toaster/default/-/with-description", // toaster.tsx:34, :127–129 description
  "toast/ui-toaster/default/-/description-only", // toaster.tsx:34, :122 optional title, :127–131 description
  "toast/ui-toaster/success/-/title-only", // toaster.tsx:35, :122–129 optional description
  "toast/ui-toaster/success/-/with-description", // toaster.tsx:35, :127–129 description
  "toast/ui-toaster/success/-/description-only", // toaster.tsx:35, :122 optional title, :127–131 description
  "toast/ui-toaster/destructive/-/title-only", // toaster.tsx:36, :122–129 optional description
  "toast/ui-toaster/destructive/-/with-description", // toaster.tsx:36, :127–129 description
  "toast/ui-toaster/destructive/-/description-only", // toaster.tsx:36, :122 optional title, :127–131 description
  "toast/ui-toaster/default/-/long-title", // toaster.tsx:121–125 title wrapping
  "toast/ui-toaster/success/-/with-action", // toaster.tsx:35, :49–67, :133–135 action
];
