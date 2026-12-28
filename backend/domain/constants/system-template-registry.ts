import { SERVICE_RECORD_LINK_DEFAULT_TEMPLATE } from "@babyjamjam/shared/message/service-record-links";
import { SERVICE_END_NOTICE_DEFAULT_CONTENT, SERVICE_END_NOTICE_SMS_TITLE } from './service-end-notice-message';

export enum SystemTemplateKey {
  GREETING = 'GREETING',
  SERVICE_INFO = 'SERVICE_INFO',
  PRICE_INFO = 'PRICE_INFO',
  REMINDER = 'REMINDER',
  THANKS = 'THANKS',
  INFO = 'INFO',
  CONTRACT_GUIDE = 'CONTRACT_GUIDE',
  CONTRACT_REMINDER = 'CONTRACT_REMINDER',
  MATERNAL_NOTICE = 'MATERNAL_NOTICE',
  SERVICE_END_NOTICE = 'SERVICE_END_NOTICE',
  SURVEY = 'SURVEY',
  PROVIDER_NOTICE = 'PROVIDER_NOTICE',
  SERVICE_RECORD_LINK = 'SERVICE_RECORD_LINK',
  SERVICE_RECORD_REMINDER = 'SERVICE_RECORD_REMINDER',
  SERVICE_RECORD_MISSED_DATES = 'SERVICE_RECORD_MISSED_DATES',
  CAREGIVER_SERVICE_START_NOTICE = 'CAREGIVER_SERVICE_START_NOTICE',
  CAREGIVER_SERVICE_END_NOTICE = 'CAREGIVER_SERVICE_END_NOTICE',
}

export interface TemplateVariable {
  key: string;
  label: string;
  type: 'string' | 'number' | 'currency';
  required: boolean;
  description?: string;
}

export interface CustomVariable {
  key: string;
  label: string;
  required: boolean;
}

export type SystemTemplateGroup = 'mother' | 'provider';

export interface TemplateContract {
  group: SystemTemplateGroup;
  groupLabel: string;
  key: SystemTemplateKey;
  name: string;
  description: string;
  requiredVariables: TemplateVariable[];
  defaultContent: string;
}

export const SYSTEM_TEMPLATE_REGISTRY: Record<SystemTemplateKey, TemplateContract> = {
  [SystemTemplateKey.PRICE_INFO]: {
    key: SystemTemplateKey.PRICE_INFO,
    name: '비용 안내',
    group: 'mother',
    groupLabel: '산모 대상',
    description: '정부지원 바우처 서비스 비용 및 입금 계좌 안내',
    requiredVariables: [
      {
        key: 'name',
        label: '산모님 성함',
        type: 'string',
        required: true,
        description: '메시지 상단 호칭에 사용',
      },
      {
        key: 'weeks',
        label: '출퇴근 주수',
        type: 'number',
        required: true,
        description: '서비스 기간(주) 표기용',
      },
      {
        key: 'duration',
        label: '평일 기준 일수',
        type: 'string',
        required: true,
        description: '서비스 기간(일) 표기용',
      },
      {
        key: 'type',
        label: '바우처 유형',
        type: 'string',
        required: true,
        description: '정부지원 바우처 유형명',
      },
      {
        key: 'fullPrice',
        label: '총 서비스 금액',
        type: 'currency',
        required: true,
        description: '원 단위 금액(문구에 "원"이 붙음)',
      },
      {
        key: 'grant',
        label: '정부 지원금액',
        type: 'currency',
        required: true,
        description: '원 단위 금액(문구에 "원"이 붙음)',
      },
      {
        key: 'actualPrice',
        label: '본인 부담금',
        type: 'currency',
        required: true,
        description: '원 단위 금액(문구에 "원"이 붙음)',
      },
      {
        key: 'bankName',
        label: '입금 은행명',
        type: 'string',
        required: true,
      },
      {
        key: 'accNum',
        label: '입금 계좌번호',
        type: 'string',
        required: true,
      },
    ],
    defaultContent: `[사회서비스 제공자 품질평가 A등급]

{{name}} 산모님~♡ 

정부지원 바우처 서비스 비용 관련해서 안내 드립니다 :)

서비스 기간: 
출퇴근 {{weeks}}주 (평일기준 {{duration}}일)
정부지원 바우처 유형: 
{{type}}

기본 서비스 금액은 
총 {{fullPrice}}원이며, 
정부 지원금액은 
{{grant}}원 입니다.

산모님께서 부담하시는 금액은 
{{actualPrice}}원 입니다.

서비스 예약을 위해 
선납하실 예약금은 
100,000원 입니다.

예약금 입금 후에 
서비스 예약이 확정 됩니다.

입금 계좌번호: 
{{bankName}} {{accNum}}
예금주: 인천 아이미래로 (김정인)

입금시 입금자명을 꼭 기재해 주세요 :)
(타인 계좌에서 송금시 산모님 성함 기재 필수)

아기의 건강과 엄마의 안정을 위해 최선을 다하겠습니다. 감사합니다.`,
  },

  [SystemTemplateKey.GREETING]: {
    key: SystemTemplateKey.GREETING,
    name: '첫 인사',
    group: 'mother',
    groupLabel: '산모 대상',
    description: '초기 문의 시 업체 소개 및 연락처/사이트 안내',
    requiredVariables: [],
    defaultContent: `[사회서비스 제공자 품질평가 A등급]
안녕하세요, 인천 아이미래로 입니다 :)
            
인천 아이미래로는 아기들의 건강과 엄마들의 안정을 최우선으로 하는 전문적인 산모 및 신생아 관리프로그램을 약속드립니다.
            
▶문의
남동구, 연수구, 동구, 중구
- 032-442-5992
            
서구, 검단구 
- 032-327-6992
            
부평구, 미추홀구 
- 032-262-5992
            
▶공식사이트
www.imirae-incheon.com
        
▶서비스 후기 더 보기
blog.naver.com/imirae-incheon`,
  },

  [SystemTemplateKey.THANKS]: {
    key: SystemTemplateKey.THANKS,
    name: '입금 확인 및 예약 완료 안내',
    group: 'mother',
    groupLabel: '산모 대상',
    description: '입금 확인 후 예약 완료 및 감사 안내',
    requiredVariables: [
      {
        key: 'name',
        label: '산모님 성함',
        type: 'string',
        required: true,
      },
    ],
    defaultContent: `[사회서비스 제공자 품질평가 A등급]

{{name}} 산모님 ~♡

입금이 확인되어 예약이 완료되었습니다. 산모님의 서비스를 잘 준비하고 있겠습니다. 예쁜 아가 순산하시면 연락주세요 :)

아기의 건강과 엄마의 안정을 위해 최선을 다하겠습니다. 감사합니다.`,
  },

  [SystemTemplateKey.CONTRACT_REMINDER]: {
    key: SystemTemplateKey.CONTRACT_REMINDER,
    name: '계약서 작성 요청',
    group: 'mother',
    groupLabel: '산모 대상',
    description: '서비스 계약서 미완료 산모에게 계약서 작성 및 서명 요청',
    requiredVariables: [
      {
        key: 'name',
        label: '산모님 성함',
        type: 'string',
        required: true,
      },
    ],
    defaultContent: `[사회서비스 제공자 품질평가 A등급]
안녕하세요, 인천 아이미래로 입니다 :)

{{name}} 산모님~♡ 

서비스 계약서가 아직 완료되지 않아 연락드립니다.

서비스 계약서는 서비스 진행을 위해 꼭 필요합니다. 계약서가 작성되지 않으면 서비스 제공에 차질이 생길 수 있으니, 서비스 시작일 전에 꼭 작성 및 서명 완료를 부탁드립니다. 추가적으로, 본인부담금 환급 신청을 위한 영수증 발급도 계약서가 완료되어야만 발급이 가능하니 꼭 빠른 시간 내에 계약서 작성 및 서명 완료를 부탁드립니다 :)

아기의 건강과 엄마의 안정을 위해 최선을 다하겠습니다. 감사합니다.`,
  },

  [SystemTemplateKey.SERVICE_END_NOTICE]: {
    key: SystemTemplateKey.SERVICE_END_NOTICE,
    name: SERVICE_END_NOTICE_SMS_TITLE,
    group: 'mother',
    groupLabel: '산모 대상',
    description: '서비스 종료 후 바우처 산모에게 본인부담금 영수증 다운로드 링크를 안내',
    requiredVariables: [
      { key: 'name', label: '산모님 성함', type: 'string', required: true },
      { key: 'receiptUrl', label: '영수증 링크', type: 'string', required: true },
    ],
    defaultContent: SERVICE_END_NOTICE_DEFAULT_CONTENT,
  },

  [SystemTemplateKey.SURVEY]: {
    key: SystemTemplateKey.SURVEY,
    name: '모니터링 설문',
    group: 'mother',
    groupLabel: '산모 대상',
    description: '서비스 이용 모니터링 설문 링크 발송',
    requiredVariables: [
      {
        key: 'name',
        label: '산모님 성함',
        type: 'string',
        required: true,
      },
    ],
    defaultContent: `[사회서비스 제공자 품질평가 A등급]

{{name}} 산모님 ~♡

서비스 받으시는 기간 동안 행복한 시간이 되셨나요?

산모신생아건강관리서비스 이용에 대한 모니터링 설문 링크 보내드립니다~ 서비스 종료에 꼭 필요한 단계이오니 7일 이내로 모니터링 설문을 완료해 주세요~

산모님 가정에 항상 행복과 평안이 가득하길 바라겠습니다 :)

모니터링 설문 링크: https://naver.me/5S9fl3OP

아기의 건강과 엄마의 안정을 위해 최선을 다하겠습니다. 감사합니다.`,
  },

  [SystemTemplateKey.SERVICE_INFO]: {
    key: SystemTemplateKey.SERVICE_INFO,
    name: '서비스 내용',
    group: 'mother',
    groupLabel: '산모 대상',
    description: '산후관리서비스 진행 전 주요 안내사항 전달',
    requiredVariables: [
      {
        key: 'name',
        label: '산모님 성함',
        type: 'string',
        required: true,
      },
    ],
    defaultContent: `[사회서비스 제공자 품질평가 A등급]
{{name}} 산모님~♡

산후관리서비스 관련 안내사항을 보내드립니다 :)

1. 관리사님의 근무시간은 오전 9시부터 오후 6시까지이며 점심 식사 시간이 포함된 1시간 휴게시간이 있습니다. 휴게시간은 산모님과 관리사님이 서로 잘 조율하셔서 사용하시면 됩니다.

2. 관리사님께서 하시는 주 업무는 신생아 케어 (신생아 목욕, 신생아 빨래, 수유, 젖병 삶기 등), 산모 음식 준비, 아기와 산모가 머무는 방의 청소와 거실과 화장실의 간단한 청소 등의 일들을 하시는데 묵은 빨래, 대청소, 베란다 청소 등의 과중한 일들은 하지 않습니다.

3. 산모님께서 도움이 필요한 일이 생겼을 시에, 제공 서비스 범위 내에서 최대한 도와드립니다. 그리고 산모님께서 젖몸살이 오면 케어해주십니다.

4. 궁금하신 점 있으시면 언제든지 문자 또는 연락 주세요 :)

아기의 건강과 엄마의 안정을 위해 최선을 다하겠습니다. 감사합니다.`,
  },

  [SystemTemplateKey.SERVICE_RECORD_LINK]: {
    key: SystemTemplateKey.SERVICE_RECORD_LINK,
    name: '제공기록지 작성 요청',
    group: 'provider',
    groupLabel: '제공인력 대상',
    description: '서비스 시작 전날 정오(한국 시간)에 제공인력에게 발송되는 제공기록지 작성 링크 SMS',
    requiredVariables: [
      {
        key: 'employeeName',
        label: '관리사님 성함',
        type: 'string',
        required: true,
        description: '제공기록지를 작성할 관리사명',
      },
      {
        key: 'clientName',
        label: '산모님 성함',
        type: 'string',
        required: true,
        description: '제공기록지 대상 고객명',
      },
      {
        key: 'serviceStartDate',
        label: '서비스 시작일',
        type: 'string',
        required: true,
        description: '배정된 서비스 시작일',
      },
      {
        key: 'serviceRecordUrl',
        label: '제공기록지 링크',
        type: 'string',
        required: false,
        description: '제공기록지 링크 또는 링크 목록 (serviceRecordLinks와 둘 중 하나 필요)',
      },
      {
        key: 'serviceRecordLinks',
        label: '아기별 제공기록지 링크 목록',
        type: 'string',
        required: false,
        description: '아기별 제공기록지 링크 목록 (serviceRecordUrl과 둘 중 하나 필요)',
      },
    ],
    defaultContent: SERVICE_RECORD_LINK_DEFAULT_TEMPLATE,
  },

  [SystemTemplateKey.REMINDER]: {
    key: SystemTemplateKey.REMINDER,
    name: '리마인드',
    group: 'mother',
    groupLabel: '산모 대상',
    description: '상담/예약 진행 중 고객 리마인드 및 안심 메시지',
    requiredVariables: [
      {
        key: 'name',
        label: '산모님 성함',
        type: 'string',
        required: true,
      },
    ],
    defaultContent: `[사회서비스 제공자 품질평가 A등급]
{{name}} 산모님~♡

아가 예뻐하시고 케어 잘하시는 
프리미엄급 관리사님으로 매칭 되도록 최대한 신경쓰겠습니다~

저도 서비스가 종료되는 때까지 산모님께서 
편안하고 행복하게 서비스 받으시는지 
지속적으로 체크하고 신경 써서 
산모님께서 만족하시는 서비스가 되도록 최선을 다하겠습니다 :)

가족 분들과 편히 상의하시고 말씀해 주세요~ 연락 기다리겠습니다 :) 

아기의 건강과 엄마의 안정을 위해 최선을 다하겠습니다. 감사합니다.`,
  },

  [SystemTemplateKey.INFO]: {
    key: SystemTemplateKey.INFO,
    name: '산모 정보 요청',
    group: 'mother',
    groupLabel: '산모 대상',
    description: '서비스 전 산모/아기 기본 정보 작성 요청',
    requiredVariables: [],
    defaultContent: `[사회서비스 제공자 품질평가 A등급]
안녕하세요, 인천 아이미래로 입니다 :)
        
서비스 진행 전 산모님과 아기의 정보를 파악하여 만족스런 서비스를 제공해드릴 수 있도록 하고 있습니다.

아래의 내용들은 서비스 진행에 필요하오니 작성을 부탁드립니다. 질문에 해당사항이 없는 것은 작성하지 않으셔도 됩니다.
        
*산모님 성함 :
*산모님 생년월일 :
*산모님 주소 :
*산모님 연락처 :
*조리원 여부 :
*출산일 :
*자연분만/제왕절개 :
*초산/경산 :
*남아/여아 :
*모유수유/분유수유/혼합수유 :
        
아기의 건강과 엄마의 안정을 위해 최선을 다하겠습니다. 감사합니다.`,
  },

  [SystemTemplateKey.CONTRACT_GUIDE]: {
    key: SystemTemplateKey.CONTRACT_GUIDE,
    name: '계약서 작성 안내',
    group: 'mother',
    groupLabel: '산모 대상',
    description: '',
    requiredVariables: [],
    defaultContent: '',
  },

  [SystemTemplateKey.MATERNAL_NOTICE]: {
    key: SystemTemplateKey.MATERNAL_NOTICE,
    name: '산모님 안내문',
    group: 'mother',
    groupLabel: '산모 대상',
    description: '',
    requiredVariables: [],
    defaultContent: '',
  },

  [SystemTemplateKey.PROVIDER_NOTICE]: {
    key: SystemTemplateKey.PROVIDER_NOTICE,
    name: '제공인력 안내문',
    group: 'provider',
    groupLabel: '제공인력 대상',
    description: '',
    requiredVariables: [],
    defaultContent: '',
  },

  [SystemTemplateKey.SERVICE_RECORD_REMINDER]: {
    key: SystemTemplateKey.SERVICE_RECORD_REMINDER,
    name: '제공기록지 미작성 알림',
    group: 'provider',
    groupLabel: '제공인력 대상',
    description: '기록이 제출되지 않은 날의 다음 날 오전 9시에 제공인력에게 발송',
    requiredVariables: [
      { key: 'employeeName', label: '관리사님 성함', type: 'string', required: true, description: '미제출 알림을 받는 관리사명' },
      { key: 'clientName', label: '산모님 성함', type: 'string', required: true, description: '제공기록지 대상 고객명' },
      { key: 'missedDate', label: '미제출 날짜', type: 'string', required: true, description: '제공기록지가 제출되지 않은 날짜 (예: 12월 10일(목))' },
      { key: 'branchName', label: '지점명', type: 'string', required: false, description: '메시지 첫 줄에 표시되는 지점명' },
      { key: 'serviceRecordUrl', label: '제공기록지 링크', type: 'string', required: false, description: '제공기록지 링크 또는 링크 목록 (serviceRecordLinks와 둘 중 하나 필요)' },
      { key: 'serviceRecordLinks', label: '아기별 제공기록지 링크 목록', type: 'string', required: false, description: '아기별 제공기록지 링크 목록 (serviceRecordUrl과 둘 중 하나 필요)' },
    ],
    defaultContent: `{{branchName}}

{{employeeName}} 관리사님, {{clientName}} 산모님의 {{missedDate}} 제공기록지가 아직 제출되지 않았습니다.

제출되지 않은 서비스 제공기록 회차를 아래 링크에서 작성해 주세요.
만약 산모님과의 협의로 서비스를 쉬신 날이라면 그대로 두셔도 됩니다.

모든 회차가 제출되지 않으면 산모님께 영수증이 발급되지 않으니 꼭 모두 제출해 주세요.

감사합니다.

제공기록지 링크
{{serviceRecordUrl}}`,
  },

  [SystemTemplateKey.SERVICE_RECORD_MISSED_DATES]: {
    key: SystemTemplateKey.SERVICE_RECORD_MISSED_DATES,
    name: '제공기록지 미제출 날짜 안내',
    group: 'provider',
    groupLabel: '제공인력 대상',
    description: '서비스 종료일 오전 9시에, 제출되지 않은 날짜가 있는 제공인력에게 발송',
    requiredVariables: [
      { key: 'employeeName', label: '관리사님 성함', type: 'string', required: true, description: '미제출 알림을 받는 관리사명' },
      { key: 'clientName', label: '산모님 성함', type: 'string', required: true, description: '제공기록지 대상 고객명' },
      { key: 'missedDates', label: '미제출 날짜 목록', type: 'string', required: true, description: '제공기록지가 제출되지 않은 날짜 목록 (예: 12월 10일(목), 12월 12일(토))' },
      { key: 'branchName', label: '지점명', type: 'string', required: false, description: '메시지 첫 줄에 표시되는 지점명' },
      { key: 'serviceRecordUrl', label: '제공기록지 링크', type: 'string', required: false, description: '제공기록지 링크 또는 링크 목록 (serviceRecordLinks와 둘 중 하나 필요)' },
      { key: 'serviceRecordLinks', label: '아기별 제공기록지 링크 목록', type: 'string', required: false, description: '아기별 제공기록지 링크 목록 (serviceRecordUrl과 둘 중 하나 필요)' },
    ],
    defaultContent: `{{branchName}}

{{employeeName}} 관리사님, 오늘은 {{clientName}} 산모님의 서비스 종료일입니다.

아직 제출되지 않은 날짜가 있습니다.
{{missedDates}}

서비스 제공기록 링크에서 빠진 날짜의 기록을 모두 작성해 주세요.

모든 회차가 제출되지 않으면 산모님께 영수증이 발급되지 않으니 꼭 모두 제출해 주세요.

감사합니다.

제공기록지 링크
{{serviceRecordUrl}}`,
  },

  [SystemTemplateKey.CAREGIVER_SERVICE_START_NOTICE]: {
    group: 'provider',
    groupLabel: '제공인력 대상',
    key: SystemTemplateKey.CAREGIVER_SERVICE_START_NOTICE,
    name: '제공인력 서비스 시작 안내',
    description: '실제 배정 일정 기준 제공인력 서비스 시작 안내',
    requiredVariables: [
      { key: 'employeeName', label: '제공인력명', type: 'string', required: true },
      { key: 'clientName', label: '고객명', type: 'string', required: true },
      { key: 'serviceStartDate', label: '배정 시작일', type: 'string', required: true },
      { key: 'branchName', label: '지점명', type: 'string', required: true },
    ],
    defaultContent: '{{employeeName}} 관리사님, {{clientName}} 고객님의 서비스가 {{serviceStartDate}}에 시작됩니다. 배정 일정과 근무 안내를 확인해 주세요. - {{branchName}}',
  },
  [SystemTemplateKey.CAREGIVER_SERVICE_END_NOTICE]: {
    group: 'provider',
    groupLabel: '제공인력 대상',
    key: SystemTemplateKey.CAREGIVER_SERVICE_END_NOTICE,
    name: '제공인력 서비스 종료 안내',
    description: '실제 배정 일정 기준 제공인력 서비스 종료 안내',
    requiredVariables: [
      { key: 'employeeName', label: '제공인력명', type: 'string', required: true },
      { key: 'clientName', label: '고객명', type: 'string', required: true },
      { key: 'serviceEndDate', label: '배정 종료일', type: 'string', required: true },
      { key: 'branchName', label: '지점명', type: 'string', required: true },
    ],
    defaultContent: '{{employeeName}} 관리사님, {{clientName}} 고객님의 서비스가 {{serviceEndDate}}에 종료됩니다. 마무리 안내를 확인해 주세요. - {{branchName}}',
  },

};

export function isCaregiverSystemTemplateKey(key: unknown): key is SystemTemplateKey.CAREGIVER_SERVICE_START_NOTICE | SystemTemplateKey.CAREGIVER_SERVICE_END_NOTICE {
  return key === SystemTemplateKey.CAREGIVER_SERVICE_START_NOTICE || key === SystemTemplateKey.CAREGIVER_SERVICE_END_NOTICE;
}
