import type { ClientEndDateChangePreview, ClientTerminationPreview } from '@babyjamjam/shared/types/service-record';

import { api } from '@/lib/api/client';

import { parseServiceRecordMissingClients } from './service-record-missing';
import type {
  Client,
  CreateClientDto,
  UpdateClientDto,
  TerminateServiceDto,
  RequestReplacementDto,
  PaginatedResponse
} from '../types';

/**
 * Clients API functions
 * All API calls go through the Next.js /api proxy for CORS safety
 */
export const clientsApi = {
  /**
   * Fetch paginated clients list
   */
  list: (params?: { page?: number; limit?: number; search?: string }) => {
    const searchParams = new URLSearchParams();
    if (params?.page) searchParams.set('page', String(params.page));
    if (params?.limit) searchParams.set('limit', String(params.limit));
    if (params?.search) searchParams.set('search', params.search);

    return api.get<PaginatedResponse<Client>>(`/clients?${searchParams.toString()}`);
  },

  listServiceRecordMissing: async () => {
    const response = await api.get<unknown>('/clients/service-record-missing');
    return { ...response, data: parseServiceRecordMissingClients(response.data) };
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
  terminateService: (id: number, dto?: TerminateServiceDto) =>
    api.patch<Client>(`/clients/${id}/terminate`, dto ?? {}),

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

  /**
   * Confirm the booking (rule 고객-04): the client stops being 예약 전 and its status
   * starts following the service dates. The response is the raw client entity
   * (no employees or badges), so callers merge only `bookingConfirmedAt` and `serviceStatus`.
   */
  confirmBooking: (id: number) =>
    api.patch<Client>(`/clients/${id}/confirm-booking`, {}),
};
