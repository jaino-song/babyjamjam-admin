// The desktop source defines the variants and states covered by the inventory.
export const INVENTORY_SAMPLE_IDS: readonly string[] = [
  "button/ui-button/default/default/rest", // button.tsx:12, :40
  "button/ui-button/default/default/disabled", // button.tsx:12, :40; :8 disabled
  "button/ui-button/default/default/loading", // button.tsx:12, :40; :116–117, :119 loading
  "button/ui-button/default/md/rest", // button.tsx:12, :41
  "button/ui-button/default/md/disabled", // button.tsx:12, :41; :8 disabled
  "button/ui-button/default/md/loading", // button.tsx:12, :41; :116–117, :119 loading
  "button/ui-button/default/sm/rest", // button.tsx:12, :42
  "button/ui-button/default/sm/disabled", // button.tsx:12, :42; :8 disabled
  "button/ui-button/default/sm/loading", // button.tsx:12, :42; :116–117, :119 loading
  "button/ui-button/default/lg/rest", // button.tsx:12, :43
  "button/ui-button/default/lg/disabled", // button.tsx:12, :43; :8 disabled
  "button/ui-button/default/lg/loading", // button.tsx:12, :43; :116–117, :119 loading
  "button/ui-button/default/icon/rest", // button.tsx:12, :44
  "button/ui-button/default/icon/disabled", // button.tsx:12, :44; :8 disabled
  "button/ui-button/default/icon/loading", // button.tsx:12, :44; :116–117, :119 loading
  "button/ui-button/positive/default/rest", // button.tsx:14, :40
  "button/ui-button/positive/default/disabled", // button.tsx:14, :40; :8 disabled
  "button/ui-button/positive/default/loading", // button.tsx:14, :40; :116–117, :119 loading
  "button/ui-button/positive/md/rest", // button.tsx:14, :41
  "button/ui-button/positive/md/disabled", // button.tsx:14, :41; :8 disabled
  "button/ui-button/positive/md/loading", // button.tsx:14, :41; :116–117, :119 loading
  "button/ui-button/positive/sm/rest", // button.tsx:14, :42
  "button/ui-button/positive/sm/disabled", // button.tsx:14, :42; :8 disabled
  "button/ui-button/positive/sm/loading", // button.tsx:14, :42; :116–117, :119 loading
  "button/ui-button/positive/lg/rest", // button.tsx:14, :43
  "button/ui-button/positive/lg/disabled", // button.tsx:14, :43; :8 disabled
  "button/ui-button/positive/lg/loading", // button.tsx:14, :43; :116–117, :119 loading
  "button/ui-button/positive/icon/rest", // button.tsx:14, :44
  "button/ui-button/positive/icon/disabled", // button.tsx:14, :44; :8 disabled
  "button/ui-button/positive/icon/loading", // button.tsx:14, :44; :116–117, :119 loading
  "button/ui-button/destructive/default/rest", // button.tsx:16, :40
  "button/ui-button/destructive/default/disabled", // button.tsx:16, :40; :8 disabled
  "button/ui-button/destructive/default/loading", // button.tsx:16, :40; :116–117, :119 loading
  "button/ui-button/destructive/md/rest", // button.tsx:16, :41
  "button/ui-button/destructive/md/disabled", // button.tsx:16, :41; :8 disabled
  "button/ui-button/destructive/md/loading", // button.tsx:16, :41; :116–117, :119 loading
  "button/ui-button/destructive/sm/rest", // button.tsx:16, :42
  "button/ui-button/destructive/sm/disabled", // button.tsx:16, :42; :8 disabled
  "button/ui-button/destructive/sm/loading", // button.tsx:16, :42; :116–117, :119 loading
  "button/ui-button/destructive/lg/rest", // button.tsx:16, :43
  "button/ui-button/destructive/lg/disabled", // button.tsx:16, :43; :8 disabled
  "button/ui-button/destructive/lg/loading", // button.tsx:16, :43; :116–117, :119 loading
  "button/ui-button/destructive/icon/rest", // button.tsx:16, :44
  "button/ui-button/destructive/icon/disabled", // button.tsx:16, :44; :8 disabled
  "button/ui-button/destructive/icon/loading", // button.tsx:16, :44; :116–117, :119 loading
  "button/ui-button/negative/default/rest", // button.tsx:18, :40
  "button/ui-button/negative/default/disabled", // button.tsx:18, :40; :8 disabled
  "button/ui-button/negative/default/loading", // button.tsx:18, :40; :116–117, :119 loading
  "button/ui-button/negative/md/rest", // button.tsx:18, :41
  "button/ui-button/negative/md/disabled", // button.tsx:18, :41; :8 disabled
  "button/ui-button/negative/md/loading", // button.tsx:18, :41; :116–117, :119 loading
  "button/ui-button/negative/sm/rest", // button.tsx:18, :42
  "button/ui-button/negative/sm/disabled", // button.tsx:18, :42; :8 disabled
  "button/ui-button/negative/sm/loading", // button.tsx:18, :42; :116–117, :119 loading
  "button/ui-button/negative/lg/rest", // button.tsx:18, :43
  "button/ui-button/negative/lg/disabled", // button.tsx:18, :43; :8 disabled
  "button/ui-button/negative/lg/loading", // button.tsx:18, :43; :116–117, :119 loading
  "button/ui-button/negative/icon/rest", // button.tsx:18, :44
  "button/ui-button/negative/icon/disabled", // button.tsx:18, :44; :8 disabled
  "button/ui-button/negative/icon/loading", // button.tsx:18, :44; :116–117, :119 loading
  "button/ui-button/outline/default/rest", // button.tsx:20, :40
  "button/ui-button/outline/default/disabled", // button.tsx:20, :40; :8 disabled
  "button/ui-button/outline/default/loading", // button.tsx:20, :40; :116–117, :119 loading
  "button/ui-button/outline/md/rest", // button.tsx:20, :41
  "button/ui-button/outline/md/disabled", // button.tsx:20, :41; :8 disabled
  "button/ui-button/outline/md/loading", // button.tsx:20, :41; :116–117, :119 loading
  "button/ui-button/outline/sm/rest", // button.tsx:20, :42
  "button/ui-button/outline/sm/disabled", // button.tsx:20, :42; :8 disabled
  "button/ui-button/outline/sm/loading", // button.tsx:20, :42; :116–117, :119 loading
  "button/ui-button/outline/lg/rest", // button.tsx:20, :43
  "button/ui-button/outline/lg/disabled", // button.tsx:20, :43; :8 disabled
  "button/ui-button/outline/lg/loading", // button.tsx:20, :43; :116–117, :119 loading
  "button/ui-button/outline/icon/rest", // button.tsx:20, :44
  "button/ui-button/outline/icon/disabled", // button.tsx:20, :44; :8 disabled
  "button/ui-button/outline/icon/loading", // button.tsx:20, :44; :116–117, :119 loading
  "button/ui-button/neutral/default/rest", // button.tsx:22, :40
  "button/ui-button/neutral/default/disabled", // button.tsx:22, :40; :8 disabled
  "button/ui-button/neutral/default/loading", // button.tsx:22, :40; :116–117, :119 loading
  "button/ui-button/neutral/md/rest", // button.tsx:22, :41
  "button/ui-button/neutral/md/disabled", // button.tsx:22, :41; :8 disabled
  "button/ui-button/neutral/md/loading", // button.tsx:22, :41; :116–117, :119 loading
  "button/ui-button/neutral/sm/rest", // button.tsx:22, :42
  "button/ui-button/neutral/sm/disabled", // button.tsx:22, :42; :8 disabled
  "button/ui-button/neutral/sm/loading", // button.tsx:22, :42; :116–117, :119 loading
  "button/ui-button/neutral/lg/rest", // button.tsx:22, :43
  "button/ui-button/neutral/lg/disabled", // button.tsx:22, :43; :8 disabled
  "button/ui-button/neutral/lg/loading", // button.tsx:22, :43; :116–117, :119 loading
  "button/ui-button/neutral/icon/rest", // button.tsx:22, :44
  "button/ui-button/neutral/icon/disabled", // button.tsx:22, :44; :8 disabled
  "button/ui-button/neutral/icon/loading", // button.tsx:22, :44; :116–117, :119 loading
  "button/ui-button/secondary/default/rest", // button.tsx:24, :40
  "button/ui-button/secondary/default/disabled", // button.tsx:24, :40; :8 disabled
  "button/ui-button/secondary/default/loading", // button.tsx:24, :40; :116–117, :119 loading
  "button/ui-button/secondary/md/rest", // button.tsx:24, :41
  "button/ui-button/secondary/md/disabled", // button.tsx:24, :41; :8 disabled
  "button/ui-button/secondary/md/loading", // button.tsx:24, :41; :116–117, :119 loading
  "button/ui-button/secondary/sm/rest", // button.tsx:24, :42
  "button/ui-button/secondary/sm/disabled", // button.tsx:24, :42; :8 disabled
  "button/ui-button/secondary/sm/loading", // button.tsx:24, :42; :116–117, :119 loading
  "button/ui-button/secondary/lg/rest", // button.tsx:24, :43
  "button/ui-button/secondary/lg/disabled", // button.tsx:24, :43; :8 disabled
  "button/ui-button/secondary/lg/loading", // button.tsx:24, :43; :116–117, :119 loading
  "button/ui-button/secondary/icon/rest", // button.tsx:24, :44
  "button/ui-button/secondary/icon/disabled", // button.tsx:24, :44; :8 disabled
  "button/ui-button/secondary/icon/loading", // button.tsx:24, :44; :116–117, :119 loading
  "button/ui-button/subtle/default/rest", // button.tsx:26, :40
  "button/ui-button/subtle/default/disabled", // button.tsx:26, :40; :8 disabled
  "button/ui-button/subtle/default/loading", // button.tsx:26, :40; :116–117, :119 loading
  "button/ui-button/subtle/md/rest", // button.tsx:26, :41
  "button/ui-button/subtle/md/disabled", // button.tsx:26, :41; :8 disabled
  "button/ui-button/subtle/md/loading", // button.tsx:26, :41; :116–117, :119 loading
  "button/ui-button/subtle/sm/rest", // button.tsx:26, :42
  "button/ui-button/subtle/sm/disabled", // button.tsx:26, :42; :8 disabled
  "button/ui-button/subtle/sm/loading", // button.tsx:26, :42; :116–117, :119 loading
  "button/ui-button/subtle/lg/rest", // button.tsx:26, :43
  "button/ui-button/subtle/lg/disabled", // button.tsx:26, :43; :8 disabled
  "button/ui-button/subtle/lg/loading", // button.tsx:26, :43; :116–117, :119 loading
  "button/ui-button/subtle/icon/rest", // button.tsx:26, :44
  "button/ui-button/subtle/icon/disabled", // button.tsx:26, :44; :8 disabled
  "button/ui-button/subtle/icon/loading", // button.tsx:26, :44; :116–117, :119 loading
  "button/ui-button/positive-outline/default/rest", // button.tsx:28, :40
  "button/ui-button/positive-outline/default/disabled", // button.tsx:28, :40; :8 disabled
  "button/ui-button/positive-outline/default/loading", // button.tsx:28, :40; :116–117, :119 loading
  "button/ui-button/positive-outline/md/rest", // button.tsx:28, :41
  "button/ui-button/positive-outline/md/disabled", // button.tsx:28, :41; :8 disabled
  "button/ui-button/positive-outline/md/loading", // button.tsx:28, :41; :116–117, :119 loading
  "button/ui-button/positive-outline/sm/rest", // button.tsx:28, :42
  "button/ui-button/positive-outline/sm/disabled", // button.tsx:28, :42; :8 disabled
  "button/ui-button/positive-outline/sm/loading", // button.tsx:28, :42; :116–117, :119 loading
  "button/ui-button/positive-outline/lg/rest", // button.tsx:28, :43
  "button/ui-button/positive-outline/lg/disabled", // button.tsx:28, :43; :8 disabled
  "button/ui-button/positive-outline/lg/loading", // button.tsx:28, :43; :116–117, :119 loading
  "button/ui-button/positive-outline/icon/rest", // button.tsx:28, :44
  "button/ui-button/positive-outline/icon/disabled", // button.tsx:28, :44; :8 disabled
  "button/ui-button/positive-outline/icon/loading", // button.tsx:28, :44; :116–117, :119 loading
  "button/ui-button/negative-outline/default/rest", // button.tsx:30, :40
  "button/ui-button/negative-outline/default/disabled", // button.tsx:30, :40; :8 disabled
  "button/ui-button/negative-outline/default/loading", // button.tsx:30, :40; :116–117, :119 loading
  "button/ui-button/negative-outline/md/rest", // button.tsx:30, :41
  "button/ui-button/negative-outline/md/disabled", // button.tsx:30, :41; :8 disabled
  "button/ui-button/negative-outline/md/loading", // button.tsx:30, :41; :116–117, :119 loading
  "button/ui-button/negative-outline/sm/rest", // button.tsx:30, :42
  "button/ui-button/negative-outline/sm/disabled", // button.tsx:30, :42; :8 disabled
  "button/ui-button/negative-outline/sm/loading", // button.tsx:30, :42; :116–117, :119 loading
  "button/ui-button/negative-outline/lg/rest", // button.tsx:30, :43
  "button/ui-button/negative-outline/lg/disabled", // button.tsx:30, :43; :8 disabled
  "button/ui-button/negative-outline/lg/loading", // button.tsx:30, :43; :116–117, :119 loading
  "button/ui-button/negative-outline/icon/rest", // button.tsx:30, :44
  "button/ui-button/negative-outline/icon/disabled", // button.tsx:30, :44; :8 disabled
  "button/ui-button/negative-outline/icon/loading", // button.tsx:30, :44; :116–117, :119 loading
  "button/ui-button/ghost/default/rest", // button.tsx:32, :40
  "button/ui-button/ghost/default/disabled", // button.tsx:32, :40; :8 disabled
  "button/ui-button/ghost/default/loading", // button.tsx:32, :40; :116–117, :119 loading
  "button/ui-button/ghost/md/rest", // button.tsx:32, :41
  "button/ui-button/ghost/md/disabled", // button.tsx:32, :41; :8 disabled
  "button/ui-button/ghost/md/loading", // button.tsx:32, :41; :116–117, :119 loading
  "button/ui-button/ghost/sm/rest", // button.tsx:32, :42
  "button/ui-button/ghost/sm/disabled", // button.tsx:32, :42; :8 disabled
  "button/ui-button/ghost/sm/loading", // button.tsx:32, :42; :116–117, :119 loading
  "button/ui-button/ghost/lg/rest", // button.tsx:32, :43
  "button/ui-button/ghost/lg/disabled", // button.tsx:32, :43; :8 disabled
  "button/ui-button/ghost/lg/loading", // button.tsx:32, :43; :116–117, :119 loading
  "button/ui-button/ghost/icon/rest", // button.tsx:32, :44
  "button/ui-button/ghost/icon/disabled", // button.tsx:32, :44; :8 disabled
  "button/ui-button/ghost/icon/loading", // button.tsx:32, :44; :116–117, :119 loading
  "button/ui-button/link/default/rest", // button.tsx:33, :40
  "button/ui-button/link/default/disabled", // button.tsx:33, :40; :8 disabled
  "button/ui-button/link/default/loading", // button.tsx:33, :40; :116–117, :119 loading
  "button/ui-button/link/md/rest", // button.tsx:33, :41
  "button/ui-button/link/md/disabled", // button.tsx:33, :41; :8 disabled
  "button/ui-button/link/md/loading", // button.tsx:33, :41; :116–117, :119 loading
  "button/ui-button/link/sm/rest", // button.tsx:33, :42
  "button/ui-button/link/sm/disabled", // button.tsx:33, :42; :8 disabled
  "button/ui-button/link/sm/loading", // button.tsx:33, :42; :116–117, :119 loading
  "button/ui-button/link/lg/rest", // button.tsx:33, :43
  "button/ui-button/link/lg/disabled", // button.tsx:33, :43; :8 disabled
  "button/ui-button/link/lg/loading", // button.tsx:33, :43; :116–117, :119 loading
  "button/ui-button/link/icon/rest", // button.tsx:33, :44
  "button/ui-button/link/icon/disabled", // button.tsx:33, :44; :8 disabled
  "button/ui-button/link/icon/loading", // button.tsx:33, :44; :116–117, :119 loading
  "button/ui-button/kakao/default/rest", // button.tsx:34, :40
  "button/ui-button/kakao/default/disabled", // button.tsx:34, :40; :8 disabled
  "button/ui-button/kakao/default/loading", // button.tsx:34, :40; :116–117, :119 loading
  "button/ui-button/kakao/md/rest", // button.tsx:34, :41
  "button/ui-button/kakao/md/disabled", // button.tsx:34, :41; :8 disabled
  "button/ui-button/kakao/md/loading", // button.tsx:34, :41; :116–117, :119 loading
  "button/ui-button/kakao/sm/rest", // button.tsx:34, :42
  "button/ui-button/kakao/sm/disabled", // button.tsx:34, :42; :8 disabled
  "button/ui-button/kakao/sm/loading", // button.tsx:34, :42; :116–117, :119 loading
  "button/ui-button/kakao/lg/rest", // button.tsx:34, :43
  "button/ui-button/kakao/lg/disabled", // button.tsx:34, :43; :8 disabled
  "button/ui-button/kakao/lg/loading", // button.tsx:34, :43; :116–117, :119 loading
  "button/ui-button/kakao/icon/rest", // button.tsx:34, :44
  "button/ui-button/kakao/icon/disabled", // button.tsx:34, :44; :8 disabled
  "button/ui-button/kakao/icon/loading", // button.tsx:34, :44; :116–117, :119 loading
  "button/ui-button/google/default/rest", // button.tsx:36, :40
  "button/ui-button/google/default/disabled", // button.tsx:36, :40; :8 disabled
  "button/ui-button/google/default/loading", // button.tsx:36, :40; :116–117, :119 loading
  "button/ui-button/google/md/rest", // button.tsx:36, :41
  "button/ui-button/google/md/disabled", // button.tsx:36, :41; :8 disabled
  "button/ui-button/google/md/loading", // button.tsx:36, :41; :116–117, :119 loading
  "button/ui-button/google/sm/rest", // button.tsx:36, :42
  "button/ui-button/google/sm/disabled", // button.tsx:36, :42; :8 disabled
  "button/ui-button/google/sm/loading", // button.tsx:36, :42; :116–117, :119 loading
  "button/ui-button/google/lg/rest", // button.tsx:36, :43
  "button/ui-button/google/lg/disabled", // button.tsx:36, :43; :8 disabled
  "button/ui-button/google/lg/loading", // button.tsx:36, :43; :116–117, :119 loading
  "button/ui-button/google/icon/rest", // button.tsx:36, :44
  "button/ui-button/google/icon/disabled", // button.tsx:36, :44; :8 disabled
  "button/ui-button/google/icon/loading", // button.tsx:36, :44; :116–117, :119 loading
  "button/ui-button/positive.quarter/md/rest", // button.tsx:47 width
  "button/ui-button/positive.half/md/rest", // button.tsx:48 width
  "button/ui-button/positive.full/md/rest", // button.tsx:49 width
  "button/ui-button/link/default/as-child", // button.tsx:33, :40; :90 asChild
  "input/ui-input/default/-/empty", // input.tsx:15, :11 placeholder
  "input/ui-input/default/-/filled", // input.tsx:15, :44 props
  "input/ui-input/default/-/disabled", // input.tsx:15, :11 disabled
  "input/ui-input/default/-/error", // input.tsx:15, :41 error
  "input/ui-input/v3/-/empty", // input.tsx:17, :11 placeholder
  "input/ui-input/v3/-/filled", // input.tsx:17, :44 props
  "input/ui-input/v3/-/disabled", // input.tsx:17, :11 disabled
  "input/ui-input/v3/-/error", // input.tsx:17, :41 error
  "input/ui-input/v3-pill/-/empty", // input.tsx:18, :11 placeholder
  "input/ui-input/v3-pill/-/filled", // input.tsx:18, :44 props
  "input/ui-input/v3-pill/-/disabled", // input.tsx:18, :11 disabled
  "input/ui-input/v3-pill/-/error", // input.tsx:18, :41 error
  "input/app-ui-form-text-input/-/-/empty", // form-section.tsx:190, :199 placeholder
  "input/app-ui-form-text-input/-/-/filled", // form-section.tsx:190, :194 props
  "input/app-ui-form-text-input/-/-/disabled", // form-section.tsx:190, :14 disabled
  "input/app-ui-form-text-input/-/-/error", // form-section.tsx:190, :200 error
  "input/app-ui-form-text-input-with-suffix/-/-/empty", // form-section.tsx:215, :236 props, :199 placeholder
  "input/app-ui-form-text-input-with-suffix/-/-/filled", // form-section.tsx:215, :236 props, :194 props
  "input/app-ui-form-text-input-with-suffix/-/-/disabled", // form-section.tsx:215, :236 props, :14 disabled
  "input/app-ui-form-text-input-with-suffix/-/-/error", // form-section.tsx:215, :236 props, :200 error
  "input/ui-title-text-input-molecule/default/-/filled", // title-text-input-molecule.tsx:130 props; input.tsx:44 props
  "input/ui-title-text-input-molecule/v3/-/empty", // title-text-input-molecule.tsx:130 props; input.tsx:11 placeholder
  "input/ui-title-text-input-molecule/v3/-/filled", // title-text-input-molecule.tsx:130 props; input.tsx:44 props
  "input/ui-title-text-input-molecule/v3/-/disabled", // title-text-input-molecule.tsx:130 props; input.tsx:11 disabled
  "input/ui-title-text-input-molecule/v3/-/error", // title-text-input-molecule.tsx:136 error; input.tsx:41 error
  "input/ui-title-text-input-molecule/v3/-/required", // title-text-input-molecule.tsx:104 required
  "input/ui-title-text-input-molecule/v3/-/hint", // title-text-input-molecule.tsx:115, :118, :121 helper text; app/ui/field-message.tsx:45 tone
  "input/ui-title-text-input-molecule/v3-pill/-/filled", // title-text-input-molecule.tsx:130 props; input.tsx:44 props
  "input/ui-textarea/-/-/empty", // textarea.tsx:6, :12 placeholder
  "input/ui-textarea/-/-/filled", // textarea.tsx:6, :18 props
  "input/ui-textarea/-/-/disabled", // textarea.tsx:14 disabled
  "input/ui-title-textarea-molecule/-/-/empty", // title-textarea-molecule.tsx:96 props; textarea.tsx:12 placeholder
  "input/ui-title-textarea-molecule/-/-/filled", // title-textarea-molecule.tsx:96 props; textarea.tsx:18 props
  "input/ui-title-textarea-molecule/-/-/disabled", // title-textarea-molecule.tsx:96 props; textarea.tsx:14 disabled
  "input/ui-title-textarea-molecule/-/-/error", // title-textarea-molecule.tsx:87, :90 helper text; app/ui/field-message.tsx:45 error
  "input/ui-title-textarea-molecule/-/-/required", // title-textarea-molecule.tsx:85 required
  "input/ui-title-textarea-molecule/-/-/hint", // title-textarea-molecule.tsx:87, :90 helper text; app/ui/field-message.tsx:45 tone
  "input/ui-select/-/default/empty", // select.tsx:37, :32 placeholder
  "input/ui-select/-/default/selected", // select.tsx:37, :14 props, :147–149 selected item indicator
  "input/ui-select/-/default/disabled", // select.tsx:37, :32 disabled
  "input/ui-select/-/default/error", // select.tsx:37, :32 error
  "input/ui-select/-/sm/empty", // select.tsx:38, :32 placeholder
  "input/ui-select/-/sm/selected", // select.tsx:38, :14 props, :147–149 selected item indicator
  "input/ui-select/-/sm/disabled", // select.tsx:38, :32 disabled
  "input/ui-select/-/sm/error", // select.tsx:38, :32 error
  "input/app-ui-form-native-select/-/-/empty", // form-section.tsx:330, :337–339 placeholder
  "input/app-ui-form-native-select/-/-/selected", // form-section.tsx:333 value
  "input/app-ui-form-native-select/-/-/disabled", // form-section.tsx:329 disabled
  "input/app-ui-form-native-select/-/-/no-icon", // form-section.tsx:358 no-icon
  "input/ui-title-select-molecule/-/-/empty", // title-select-molecule.tsx:120 placeholder; select.tsx:32 placeholder
  "input/ui-title-select-molecule/-/-/selected", // title-select-molecule.tsx:109 value; select.tsx:14 props
  "input/ui-title-select-molecule/-/-/disabled", // title-select-molecule.tsx:111 disabled; select.tsx:32 disabled
  "input/ui-title-select-molecule/-/-/error", // title-select-molecule.tsx:100, :103 helper text; app/ui/field-message.tsx:45 error
  "input/ui-title-select-molecule/-/-/required", // title-select-molecule.tsx:98 required
  "input/ui-title-select-molecule/-/-/hint", // title-select-molecule.tsx:100, :103 helper text; app/ui/field-message.tsx:45 tone
  "input/ui-checkbox/-/-/unchecked", // checkbox.tsx:15 unchecked base
  "input/ui-checkbox/-/-/checked", // checkbox.tsx:18 checked
  "input/ui-checkbox/-/-/unchecked.disabled", // checkbox.tsx:15, :17 disabled
  "input/ui-checkbox/-/-/checked.disabled", // checkbox.tsx:17–18 checked and disabled
  "input/ui-checkbox/-/-/indeterminate", // checkbox.tsx:21 props, :26 indicator icon
  "input/ui-switch/-/-/unchecked", // switch.tsx:19 unchecked
  "input/ui-switch/-/-/checked", // switch.tsx:19 checked
  "input/ui-switch/-/-/unchecked.disabled", // switch.tsx:19 unchecked.disabled
  "input/ui-switch/-/-/checked.disabled", // switch.tsx:19 checked.disabled
  "input/app-ui-form-switch-row/-/default/unchecked", // form-section.tsx:446, :470 checked; switch.tsx:19 unchecked
  "input/app-ui-form-switch-row/-/default/checked", // form-section.tsx:446, :470 checked; switch.tsx:19 checked
  "input/app-ui-form-switch-row/-/default/unchecked.disabled", // form-section.tsx:446, :470 checked, :474 disabled; switch.tsx:19 unchecked and disabled
  "input/app-ui-form-switch-row/-/default/checked.disabled", // form-section.tsx:446, :470 checked, :474 disabled; switch.tsx:19 checked and disabled
  "input/app-ui-form-switch-row/-/control/unchecked", // form-section.tsx:447, :470 checked; switch.tsx:19 unchecked
  "input/app-ui-form-switch-row/-/control/checked", // form-section.tsx:447, :470 checked; switch.tsx:19 checked
  "input/app-ui-form-switch-row/-/control/unchecked.disabled", // form-section.tsx:447, :470 checked, :474 disabled; switch.tsx:19 unchecked and disabled
  "input/app-ui-form-switch-row/-/control/checked.disabled", // form-section.tsx:447, :470 checked, :474 disabled; switch.tsx:19 checked and disabled
  "input/app-ui-form-chip/-/-/rest", // form-section.tsx:376 rest
  "input/app-ui-form-chip/-/-/selected", // form-section.tsx:393 selected
  "input/app-ui-form-chip/-/-/rest.disabled", // form-section.tsx:392 rest.disabled
  "input/app-ui-form-chip/-/-/selected.disabled", // form-section.tsx:392 selected.disabled
  "card/ui-card/default/-/rest", // card.tsx:22, :56 CardHeader
  "card/ui-card/v3/-/rest", // card.tsx:23, :57 CardHeader
  "card/ui-card-shell/default/-/rest", // card-shell.tsx:19–22
  "card/ui-card-shell/default/-/static", // card-shell.tsx:22 animated
  "card/ui-card-shell/v3/-/rest", // card-shell.tsx:11, :18 props; card.tsx:23 variant
  "card/ui-surface-card/-/-/rest", // surface-card.tsx:55 rest
  "card/ui-surface-card/-/-/static", // surface-card.tsx:54 animated; card-shell.tsx:22 animation
  "card/ui-app-content-card/default/-/rest", // app-surface.tsx:37 default
  "card/ui-app-content-card/muted/-/rest", // app-surface.tsx:39 muted
  "card/ui-app-content-card/outlined/-/rest", // app-surface.tsx:41 outlined
  "card/ui-app-content-card/default.eyebrow/-/rest", // app-surface.tsx:45 default.eyebrow
  "card/ui-app-content-card/body/-/rest", // app-surface.tsx:50 body
  "card/ui-app-content-card/body-outlined/-/rest", // app-surface.tsx:52 body-outlined
  "card/v3-info-card/-/-/rest", // InfoCard.tsx:30, :53–54 surface
  "card/v3-form-card/-/-/rest", // FormCard.tsx:18, :38 surface; app-surface.tsx:41 outlined
  "card/v3-stat-mini/default/-/rest", // StatMini.tsx:44, :49, :68 defaults
  "card/v3-stat-mini/responsive-square/-/rest", // StatMini.tsx:64–67 density
  "card/v3-stat-mini/default.color-1/-/rest", // StatMini.tsx:33, :62 colorIndex
  "card/v3-stat-mini/default.color-2/-/rest", // StatMini.tsx:34, :62 colorIndex
  "card/v3-stat-mini/default.color-3/-/rest", // StatMini.tsx:35, :62 colorIndex
  "card/v3-stat-mini/default/-/loading", // StatMini.tsx:86–87, :94 isLoading
  "card/v3-stat-mini/default/-/marked", // StatMini.tsx:128, :131, :133 marker
  "card/v3-stat-mini/default.interactive/-/rest", // StatMini.tsx:141 interactive
  "card/v3-stat-mini/default.interactive/-/disabled", // StatMini.tsx:141 interactive, :152 disabled; button.tsx:8 disabled
  "card/v3-quick-action-button/color-0/-/rest", // QuickActionButton.tsx:20 color
  "card/v3-quick-action-button/color-1/-/rest", // QuickActionButton.tsx:21 color
  "card/v3-quick-action-button/color-2/-/rest", // QuickActionButton.tsx:22 color
  "card/v3-quick-action-button/color-3/-/rest", // QuickActionButton.tsx:23 color
  "card/v3-quick-action-button/color-0/-/animated", // QuickActionButton.tsx:44, :59 animationDelay
  "card/ui-alert/default/-/rest", // alert.tsx:12 variant
  "card/ui-alert/destructive/-/rest", // alert.tsx:13 variant
  "card/ui-alert/success/-/rest", // alert.tsx:15 variant
  "card/ui-alert/warning/-/rest", // alert.tsx:17 variant
  "card/ui-alert/info/-/rest", // alert.tsx:19 variant
  "card/ui-alert/default/-/dismissible", // alert.tsx:12, :55 onClose, :61 close button style
  "badge/app-ui-status-badge/neutral/default/rest", // app/ui/status-badge.tsx:15, :44
  "badge/app-ui-status-pill/neutral/default/rest", // app/ui/status-badge.tsx:15, :44, :80 alias
  "badge/app-ui-status-badge/neutral/sm/rest", // app/ui/status-badge.tsx:15, :43
  "badge/app-ui-status-pill/neutral/sm/rest", // app/ui/status-badge.tsx:15, :43, :80 alias
  "badge/app-ui-status-badge/neutral/lg/rest", // app/ui/status-badge.tsx:15, :45
  "badge/app-ui-status-pill/neutral/lg/rest", // app/ui/status-badge.tsx:15, :45, :80 alias
  "badge/app-ui-status-badge/primary/default/rest", // app/ui/status-badge.tsx:16, :44
  "badge/app-ui-status-pill/primary/default/rest", // app/ui/status-badge.tsx:16, :44, :80 alias
  "badge/app-ui-status-badge/primary/sm/rest", // app/ui/status-badge.tsx:16, :43
  "badge/app-ui-status-pill/primary/sm/rest", // app/ui/status-badge.tsx:16, :43, :80 alias
  "badge/app-ui-status-badge/primary/lg/rest", // app/ui/status-badge.tsx:16, :45
  "badge/app-ui-status-pill/primary/lg/rest", // app/ui/status-badge.tsx:16, :45, :80 alias
  "badge/app-ui-status-badge/info/default/rest", // app/ui/status-badge.tsx:17, :44
  "badge/app-ui-status-pill/info/default/rest", // app/ui/status-badge.tsx:17, :44, :80 alias
  "badge/app-ui-status-badge/info/sm/rest", // app/ui/status-badge.tsx:17, :43
  "badge/app-ui-status-pill/info/sm/rest", // app/ui/status-badge.tsx:17, :43, :80 alias
  "badge/app-ui-status-badge/info/lg/rest", // app/ui/status-badge.tsx:17, :45
  "badge/app-ui-status-pill/info/lg/rest", // app/ui/status-badge.tsx:17, :45, :80 alias
  "badge/app-ui-status-badge/success/default/rest", // app/ui/status-badge.tsx:18, :44
  "badge/app-ui-status-pill/success/default/rest", // app/ui/status-badge.tsx:18, :44, :80 alias
  "badge/app-ui-status-badge/success/sm/rest", // app/ui/status-badge.tsx:18, :43
  "badge/app-ui-status-pill/success/sm/rest", // app/ui/status-badge.tsx:18, :43, :80 alias
  "badge/app-ui-status-badge/success/lg/rest", // app/ui/status-badge.tsx:18, :45
  "badge/app-ui-status-pill/success/lg/rest", // app/ui/status-badge.tsx:18, :45, :80 alias
  "badge/app-ui-status-badge/warning/default/rest", // app/ui/status-badge.tsx:19, :44
  "badge/app-ui-status-pill/warning/default/rest", // app/ui/status-badge.tsx:19, :44, :80 alias
  "badge/app-ui-status-badge/warning/sm/rest", // app/ui/status-badge.tsx:19, :43
  "badge/app-ui-status-pill/warning/sm/rest", // app/ui/status-badge.tsx:19, :43, :80 alias
  "badge/app-ui-status-badge/warning/lg/rest", // app/ui/status-badge.tsx:19, :45
  "badge/app-ui-status-pill/warning/lg/rest", // app/ui/status-badge.tsx:19, :45, :80 alias
  "badge/app-ui-status-badge/danger/default/rest", // app/ui/status-badge.tsx:20, :44
  "badge/app-ui-status-pill/danger/default/rest", // app/ui/status-badge.tsx:20, :44, :80 alias
  "badge/app-ui-status-badge/danger/sm/rest", // app/ui/status-badge.tsx:20, :43
  "badge/app-ui-status-pill/danger/sm/rest", // app/ui/status-badge.tsx:20, :43, :80 alias
  "badge/app-ui-status-badge/danger/lg/rest", // app/ui/status-badge.tsx:20, :45
  "badge/app-ui-status-pill/danger/lg/rest", // app/ui/status-badge.tsx:20, :45, :80 alias
  "badge/app-ui-status-badge/rejected-by-reviewer/default/rest", // app/ui/status-badge.tsx:21, :44
  "badge/app-ui-status-pill/rejected-by-reviewer/default/rest", // app/ui/status-badge.tsx:21, :44, :80 alias
  "badge/app-ui-status-badge/rejected-by-reviewer/sm/rest", // app/ui/status-badge.tsx:21, :43
  "badge/app-ui-status-pill/rejected-by-reviewer/sm/rest", // app/ui/status-badge.tsx:21, :43, :80 alias
  "badge/app-ui-status-badge/rejected-by-reviewer/lg/rest", // app/ui/status-badge.tsx:21, :45
  "badge/app-ui-status-pill/rejected-by-reviewer/lg/rest", // app/ui/status-badge.tsx:21, :45, :80 alias
  "badge/app-ui-status-badge/amber/default/rest", // app/ui/status-badge.tsx:22, :44
  "badge/app-ui-status-pill/amber/default/rest", // app/ui/status-badge.tsx:22, :44, :80 alias
  "badge/app-ui-status-badge/amber/sm/rest", // app/ui/status-badge.tsx:22, :43
  "badge/app-ui-status-pill/amber/sm/rest", // app/ui/status-badge.tsx:22, :43, :80 alias
  "badge/app-ui-status-badge/amber/lg/rest", // app/ui/status-badge.tsx:22, :45
  "badge/app-ui-status-pill/amber/lg/rest", // app/ui/status-badge.tsx:22, :45, :80 alias
  "badge/app-ui-status-badge/outline/default/rest", // app/ui/status-badge.tsx:23, :44
  "badge/app-ui-status-pill/outline/default/rest", // app/ui/status-badge.tsx:23, :44, :80 alias
  "badge/app-ui-status-badge/outline/sm/rest", // app/ui/status-badge.tsx:23, :43
  "badge/app-ui-status-pill/outline/sm/rest", // app/ui/status-badge.tsx:23, :43, :80 alias
  "badge/app-ui-status-badge/outline/lg/rest", // app/ui/status-badge.tsx:23, :45
  "badge/app-ui-status-pill/outline/lg/rest", // app/ui/status-badge.tsx:23, :45, :80 alias
  "badge/app-ui-status-badge/pre-booking/default/rest", // app/ui/status-badge.tsx:26, :44
  "badge/app-ui-status-pill/pre-booking/default/rest", // app/ui/status-badge.tsx:26, :44, :80 alias
  "badge/app-ui-status-badge/pre-booking/sm/rest", // app/ui/status-badge.tsx:26, :43
  "badge/app-ui-status-pill/pre-booking/sm/rest", // app/ui/status-badge.tsx:26, :43, :80 alias
  "badge/app-ui-status-badge/pre-booking/lg/rest", // app/ui/status-badge.tsx:26, :45
  "badge/app-ui-status-pill/pre-booking/lg/rest", // app/ui/status-badge.tsx:26, :45, :80 alias
  "badge/app-ui-status-badge/waiting/default/rest", // app/ui/status-badge.tsx:27, :44
  "badge/app-ui-status-pill/waiting/default/rest", // app/ui/status-badge.tsx:27, :44, :80 alias
  "badge/app-ui-status-badge/waiting/sm/rest", // app/ui/status-badge.tsx:27, :43
  "badge/app-ui-status-pill/waiting/sm/rest", // app/ui/status-badge.tsx:27, :43, :80 alias
  "badge/app-ui-status-badge/waiting/lg/rest", // app/ui/status-badge.tsx:27, :45
  "badge/app-ui-status-pill/waiting/lg/rest", // app/ui/status-badge.tsx:27, :45, :80 alias
  "badge/app-ui-status-badge/in-progress/default/rest", // app/ui/status-badge.tsx:28, :44
  "badge/app-ui-status-pill/in-progress/default/rest", // app/ui/status-badge.tsx:28, :44, :80 alias
  "badge/app-ui-status-badge/in-progress/sm/rest", // app/ui/status-badge.tsx:28, :43
  "badge/app-ui-status-pill/in-progress/sm/rest", // app/ui/status-badge.tsx:28, :43, :80 alias
  "badge/app-ui-status-badge/in-progress/lg/rest", // app/ui/status-badge.tsx:28, :45
  "badge/app-ui-status-pill/in-progress/lg/rest", // app/ui/status-badge.tsx:28, :45, :80 alias
  "badge/app-ui-status-badge/completed/default/rest", // app/ui/status-badge.tsx:29, :44
  "badge/app-ui-status-pill/completed/default/rest", // app/ui/status-badge.tsx:29, :44, :80 alias
  "badge/app-ui-status-badge/completed/sm/rest", // app/ui/status-badge.tsx:29, :43
  "badge/app-ui-status-pill/completed/sm/rest", // app/ui/status-badge.tsx:29, :43, :80 alias
  "badge/app-ui-status-badge/completed/lg/rest", // app/ui/status-badge.tsx:29, :45
  "badge/app-ui-status-pill/completed/lg/rest", // app/ui/status-badge.tsx:29, :45, :80 alias
  "badge/app-ui-status-badge/terminated/default/rest", // app/ui/status-badge.tsx:30, :44
  "badge/app-ui-status-pill/terminated/default/rest", // app/ui/status-badge.tsx:30, :44, :80 alias
  "badge/app-ui-status-badge/terminated/sm/rest", // app/ui/status-badge.tsx:30, :43
  "badge/app-ui-status-pill/terminated/sm/rest", // app/ui/status-badge.tsx:30, :43, :80 alias
  "badge/app-ui-status-badge/terminated/lg/rest", // app/ui/status-badge.tsx:30, :45
  "badge/app-ui-status-pill/terminated/lg/rest", // app/ui/status-badge.tsx:30, :45, :80 alias
  "badge/app-ui-status-badge/replacement-requested/default/rest", // app/ui/status-badge.tsx:31, :44
  "badge/app-ui-status-pill/replacement-requested/default/rest", // app/ui/status-badge.tsx:31, :44, :80 alias
  "badge/app-ui-status-badge/replacement-requested/sm/rest", // app/ui/status-badge.tsx:31, :43
  "badge/app-ui-status-pill/replacement-requested/sm/rest", // app/ui/status-badge.tsx:31, :43, :80 alias
  "badge/app-ui-status-badge/replacement-requested/lg/rest", // app/ui/status-badge.tsx:31, :45
  "badge/app-ui-status-pill/replacement-requested/lg/rest", // app/ui/status-badge.tsx:31, :45, :80 alias
  "badge/app-ui-status-badge/doc-created/default/rest", // app/ui/status-badge.tsx:33, :44
  "badge/app-ui-status-pill/doc-created/default/rest", // app/ui/status-badge.tsx:33, :44, :80 alias
  "badge/app-ui-status-badge/doc-created/sm/rest", // app/ui/status-badge.tsx:33, :43
  "badge/app-ui-status-pill/doc-created/sm/rest", // app/ui/status-badge.tsx:33, :43, :80 alias
  "badge/app-ui-status-badge/doc-created/lg/rest", // app/ui/status-badge.tsx:33, :45
  "badge/app-ui-status-pill/doc-created/lg/rest", // app/ui/status-badge.tsx:33, :45, :80 alias
  "badge/app-ui-status-badge/doc-requested/default/rest", // app/ui/status-badge.tsx:34, :44
  "badge/app-ui-status-pill/doc-requested/default/rest", // app/ui/status-badge.tsx:34, :44, :80 alias
  "badge/app-ui-status-badge/doc-requested/sm/rest", // app/ui/status-badge.tsx:34, :43
  "badge/app-ui-status-pill/doc-requested/sm/rest", // app/ui/status-badge.tsx:34, :43, :80 alias
  "badge/app-ui-status-badge/doc-requested/lg/rest", // app/ui/status-badge.tsx:34, :45
  "badge/app-ui-status-pill/doc-requested/lg/rest", // app/ui/status-badge.tsx:34, :45, :80 alias
  "badge/app-ui-status-badge/doc-opened/default/rest", // app/ui/status-badge.tsx:35, :44
  "badge/app-ui-status-pill/doc-opened/default/rest", // app/ui/status-badge.tsx:35, :44, :80 alias
  "badge/app-ui-status-badge/doc-opened/sm/rest", // app/ui/status-badge.tsx:35, :43
  "badge/app-ui-status-pill/doc-opened/sm/rest", // app/ui/status-badge.tsx:35, :43, :80 alias
  "badge/app-ui-status-badge/doc-opened/lg/rest", // app/ui/status-badge.tsx:35, :45
  "badge/app-ui-status-pill/doc-opened/lg/rest", // app/ui/status-badge.tsx:35, :45, :80 alias
  "badge/app-ui-status-badge/doc-completed/default/rest", // app/ui/status-badge.tsx:36, :44
  "badge/app-ui-status-pill/doc-completed/default/rest", // app/ui/status-badge.tsx:36, :44, :80 alias
  "badge/app-ui-status-badge/doc-completed/sm/rest", // app/ui/status-badge.tsx:36, :43
  "badge/app-ui-status-pill/doc-completed/sm/rest", // app/ui/status-badge.tsx:36, :43, :80 alias
  "badge/app-ui-status-badge/doc-completed/lg/rest", // app/ui/status-badge.tsx:36, :45
  "badge/app-ui-status-pill/doc-completed/lg/rest", // app/ui/status-badge.tsx:36, :45, :80 alias
  "badge/app-ui-status-badge/doc-rejected/default/rest", // app/ui/status-badge.tsx:37, :44
  "badge/app-ui-status-pill/doc-rejected/default/rest", // app/ui/status-badge.tsx:37, :44, :80 alias
  "badge/app-ui-status-badge/doc-rejected/sm/rest", // app/ui/status-badge.tsx:37, :43
  "badge/app-ui-status-pill/doc-rejected/sm/rest", // app/ui/status-badge.tsx:37, :43, :80 alias
  "badge/app-ui-status-badge/doc-rejected/lg/rest", // app/ui/status-badge.tsx:37, :45
  "badge/app-ui-status-pill/doc-rejected/lg/rest", // app/ui/status-badge.tsx:37, :45, :80 alias
  "badge/app-ui-status-badge/doc-revoked/default/rest", // app/ui/status-badge.tsx:38, :44
  "badge/app-ui-status-pill/doc-revoked/default/rest", // app/ui/status-badge.tsx:38, :44, :80 alias
  "badge/app-ui-status-badge/doc-revoked/sm/rest", // app/ui/status-badge.tsx:38, :43
  "badge/app-ui-status-pill/doc-revoked/sm/rest", // app/ui/status-badge.tsx:38, :43, :80 alias
  "badge/app-ui-status-badge/doc-revoked/lg/rest", // app/ui/status-badge.tsx:38, :45
  "badge/app-ui-status-pill/doc-revoked/lg/rest", // app/ui/status-badge.tsx:38, :45, :80 alias
  "badge/app-ui-status-badge/doc-deleted/default/rest", // app/ui/status-badge.tsx:39, :44
  "badge/app-ui-status-pill/doc-deleted/default/rest", // app/ui/status-badge.tsx:39, :44, :80 alias
  "badge/app-ui-status-badge/doc-deleted/sm/rest", // app/ui/status-badge.tsx:39, :43
  "badge/app-ui-status-pill/doc-deleted/sm/rest", // app/ui/status-badge.tsx:39, :43, :80 alias
  "badge/app-ui-status-badge/doc-deleted/lg/rest", // app/ui/status-badge.tsx:39, :45
  "badge/app-ui-status-pill/doc-deleted/lg/rest", // app/ui/status-badge.tsx:39, :45, :80 alias
  "badge/app-ui-status-badge/default/default/rest", // app/ui/status-badge.tsx:40, :44
  "badge/app-ui-status-pill/default/default/rest", // app/ui/status-badge.tsx:40, :44, :80 alias
  "badge/app-ui-status-badge/default/sm/rest", // app/ui/status-badge.tsx:40, :43
  "badge/app-ui-status-pill/default/sm/rest", // app/ui/status-badge.tsx:40, :43, :80 alias
  "badge/app-ui-status-badge/default/lg/rest", // app/ui/status-badge.tsx:40, :45
  "badge/app-ui-status-pill/default/lg/rest", // app/ui/status-badge.tsx:40, :45, :80 alias
  "badge/v3-status-badge/active/sm/rest", // v3/StatusBadge.tsx:28 token lookup; shared/src/tokens/status-badge.ts:30; app/ui/status-badge.tsx:16 variant, :43 size
  "badge/v3-status-badge/pre-booking/sm/rest", // v3/StatusBadge.tsx:28 token lookup; shared/src/tokens/status-badge.ts:31; app/ui/status-badge.tsx:15 variant, :43 size
  "badge/v3-status-badge/pending/sm/rest", // v3/StatusBadge.tsx:28 token lookup; shared/src/tokens/status-badge.ts:35; app/ui/status-badge.tsx:15 variant, :43 size
  "badge/v3-status-badge/review/sm/rest", // v3/StatusBadge.tsx:28 token lookup; shared/src/tokens/status-badge.ts:36; app/ui/status-badge.tsx:19 variant, :43 size
  "badge/v3-status-badge/terminated/sm/rest", // v3/StatusBadge.tsx:28 token lookup; shared/src/tokens/status-badge.ts:37; app/ui/status-badge.tsx:20 variant, :43 size
  "badge/v3-status-badge/expired/sm/rest", // v3/StatusBadge.tsx:28 token lookup; shared/src/tokens/status-badge.ts:38; app/ui/status-badge.tsx:20 variant, :43 size
  "badge/v3-status-badge/completed/sm/rest", // v3/StatusBadge.tsx:28 token lookup; shared/src/tokens/status-badge.ts:39; app/ui/status-badge.tsx:18 variant, :43 size
  "badge/v3-status-badge/signed/sm/rest", // v3/StatusBadge.tsx:28 token lookup; shared/src/tokens/status-badge.ts:34; app/ui/status-badge.tsx:16 variant, :43 size
  "badge/v3-status-badge/breast-pump/sm/rest", // v3/StatusBadge.tsx:28 token lookup; shared/src/tokens/status-badge.ts:42; app/ui/status-badge.tsx:16 variant, :43 size
  "badge/v3-status-badge/care-center/sm/rest", // v3/StatusBadge.tsx:28 token lookup; shared/src/tokens/status-badge.ts:45; app/ui/status-badge.tsx:16 variant, :43 size
  "badge/v3-status-badge/rejected-by-reviewer/sm/rest", // v3/StatusBadge.tsx:21 contract status; app/ui/status-badge.tsx:21 variant, :43 size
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
  "badge/ui-badge/default/-/rest", // ui/badge.tsx:12 variant
  "badge/ui-badge/secondary/-/rest", // ui/badge.tsx:13 variant
  "badge/ui-badge/destructive/-/rest", // ui/badge.tsx:15 variant
  "badge/ui-badge/outline/-/rest", // ui/badge.tsx:17 variant
  "badge/ui-badge/ghost/-/rest", // ui/badge.tsx:19 variant
  "badge/ui-badge/link/-/rest", // ui/badge.tsx:20 variant
  "badge/ui-badge/success/-/rest", // ui/badge.tsx:22 variant
  "badge/ui-badge/warning/-/rest", // ui/badge.tsx:24 variant
  "badge/ui-badge/info/-/rest", // ui/badge.tsx:26 variant
  "badge/ui-badge/v3/-/rest", // ui/badge.tsx:28 variant
  "badge/ui-badge/v3-active/-/rest", // ui/badge.tsx:29 variant
  "badge/ui-badge/v3-pending/-/rest", // ui/badge.tsx:31 variant
  "badge/ui-badge/v3-expired/-/rest", // ui/badge.tsx:33 variant
  "badge/ui-badge/v3-info/-/rest", // ui/badge.tsx:35 variant
  "badge/ui-badge/default/-/error", // ui/badge.tsx:8 aria-invalid
  "badge/ui-badge/link/-/as-child", // ui/badge.tsx:48–52 asChild
  "overlay/ui-dialog/-/-/rest", // dialog.tsx:24 trigger, :30 portal, :58 content, :81–82 surface
  "toast/ui-toaster/default/-/title-only", // toaster.tsx:28, :68–73 optional title and description
  "toast/ui-toaster/default/-/with-description", // toaster.tsx:28, :71–73 description
  "toast/ui-toaster/default/-/description-only", // toaster.tsx:28, :68 optional title, :71–73 description
  "toast/ui-toaster/success/-/title-only", // toaster.tsx:29, :68–73 optional title and description
  "toast/ui-toaster/success/-/with-description", // toaster.tsx:29, :71–73 description
  "toast/ui-toaster/success/-/description-only", // toaster.tsx:29, :68 optional title, :71–73 description
  "toast/ui-toaster/destructive/-/title-only", // toaster.tsx:30, :68–73 optional title and description
  "toast/ui-toaster/destructive/-/with-description", // toaster.tsx:30, :71–73 description
  "toast/ui-toaster/destructive/-/description-only", // toaster.tsx:30, :68 optional title, :71–73 description
  "toast/ui-toaster/default/-/long-title", // toaster.tsx:28, :69 title
];
