# 계약 없는 본인부담금 영수증 양식 등록

지점이 영수증을 발행하려면 문자 발신번호 승인이 필요하다. 승인된 양식도 Supabase Storage의 `documents` 버킷에 `standalone-receipt-templates/<소문자 지점 ID>/<TEMPLATE_SHA256>.png` 경로로 등록되어 있어야 한다. 해시의 정본은 `backend/infrastructure/pdf/standalone-receipt-template.loader.ts`의 `TEMPLATE_SHA256` 상수다.

양식에는 기관 직인이 들어 있다. PDF 원본과 PNG는 저장소에 커밋하지 않는다. 양식을 지점에 등록하는 것은 해당 지점에 이 직인으로 영수증을 발행하도록 허용하는 결정이다.

1. 운영자가 관리하는 승인된 영수증 양식 PDF를 `pdftoppm -r 300 -png`로 렌더링한다. 2026-12-07에 Poppler 26.06.0으로 승인된 해시를 재현했다.
2. PNG의 SHA-256을 `TEMPLATE_SHA256`과 비교한다. Poppler 버전이 다르면 PNG 바이트가 달라질 수 있다. 해시가 일치하지 않으면 업로드하지 않는다.
3. 발행을 허용한 지점마다 위 경로에 PNG를 한 번만 업로드한다. 이미 있는 객체는 덮어쓰지 않는다.
4. 업로드한 객체를 다시 내려받고 SHA-256이 `TEMPLATE_SHA256`과 일치하는지 확인한다.

계약 기반 영수증(자동 종료 안내 포함)도 이 양식으로 만든다. 양식이 없거나 사용할 수 없으면 계약서 PDF의 영수증 쪽을 대신 보낸다.

고객 메뉴의 수동 영수증은 양식이 없거나 사용할 수 없으면 `RECEIPT_TEMPLATE_UNAVAILABLE`로 거절된다. 문자 발신번호가 승인되지 않았으면 `MESSAGE_SENDER_NOT_APPROVED`로 거절된다.
