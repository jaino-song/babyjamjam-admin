import { api } from '@/lib/api/client';
import type { ClientEndDateChangePreview, ClientTerminationPreview } from '@babyjamjam/shared/types/service-record';

import { parseServiceRecordMissingClients } from './service-record-missing';
import type {
  Client,
  CreateClientDto,
  UpdateClientDto,
  TerminateServiceDto,
  RequestReplacementDto,
  PaginatedResponse,
  ClientListSummary,
  ClientListTab,
  ClientDocumentFilter,
  ClientDocumentSummary,
} from '../types';

export interface ClientListParams {
  page?: number;
  limit?: number;
  search?: string;
  tab?: ClientListTab;
  documentFilter?: ClientDocumentFilter;
}

export interface ClientListSummaryParams {
  search?: string;
}

/**
 * Clients API functions
 * All API calls go through the Next.js /api proxy for CORS safety
 */
export const clientsApi = {
  listServiceRecordMissing: async () => {
    const response = await api.get<unknown>('/clients/service-record-missing');
    return { ...response, data: parseServiceRecordMissingClients(response.data) };
  },

  /**
   * Fetch paginated clients list
   */
  list: (params?: ClientListParams) => {
    const searchParams = new URLSearchParams();
    if (params?.page !== undefined) searchParams.set('page', String(params.page));
    if (params?.limit !== undefined) searchParams.set('limit', String(params.limit));
    if (params?.search !== undefined) searchParams.set('search', params.search);
    if (params?.tab !== undefined) searchParams.set('tab', params.tab);
    if (params?.documentFilter !== undefined) searchParams.set('documentFilter', params.documentFilter);

    return api.get<PaginatedResponse<Client>>(`/clients?${searchParams.toString()}`);
  },

  /** Fetch which clients have a document to review, awaiting a signature, or expired. */
  documentSummary: () => api.get<ClientDocumentSummary>('/clients/document-summary'),

  /**
   * Fetch branch- and search-scoped directory metrics.
   *
   * The backend owns search matching, so the text is forwarded verbatim.
   */
  listSummary: (params?: ClientListSummaryParams) => {
    const searchParams = new URLSearchParams();
    if (params?.search !== undefined) searchParams.set('search', params.search);

    const query = searchParams.toString();
    return api.get<ClientListSummary>(
      query ? `/clients/list-summary?${query}` : '/clients/list-summary',
    );
  },

  /**
   * Fetch all clients (non-paginated, for dropdowns)
   */
  listAll: () => api.get<Client[]>('/clients'),

  /**
   * Fetch single client by ID
   */
  getById: (id: number) => api.get<Client>(`/clients/${id}`),

  /**
   * Create new client
   */
  create: (data: CreateClientDto) => api.post<Client>('/clients', data),

  /**
   * Update existing client
   */
  update: (id: number, data: UpdateClientDto) => api.patch<Client>(`/clients/${id}`, data),

  previewEndDateChange: (id: number, body: { endDate: string; expectedEndDate?: string | null }) =>
    api.post<ClientEndDateChangePreview>(`/clients/${id}/end-date-change/preview`, body),

  previewTermination: (id: number) =>
    api.post<ClientTerminationPreview>(`/clients/${id}/terminate/preview`),

  /**
   * Delete client
   */
  delete: (id: number) => api.delete(`/clients/${id}`),

  /**
   * Terminate service for a client
   * Changes serviceStatus to 'terminated'
   */
  terminateService: (id: number, dto: TerminateServiceDto) =>
    api.patch<Client>(`/clients/${id}/terminate`, dto),

  /**
   * Request employee replacement for a client
   * Changes serviceStatus to 'replacement_requested'
   */
  requestReplacement: (id: number, dto: RequestReplacementDto) =>
    api.patch<Client>(`/clients/${id}/request-replacement`, dto),

  /**
   * Complete the employee replacement process
   * Changes serviceStatus back to 'active' (or computed status)
   */
  completeReplacement: (id: number) =>
    api.patch<Client>(`/clients/${id}/complete-replacement`, {}),

  confirmBooking: (id: number) =>
    api.patch<Client>(`/clients/${id}/confirm-booking`, {}),

};
