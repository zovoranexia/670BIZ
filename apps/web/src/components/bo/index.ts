/**
 * Backoffice UI kit. Module screens import from '@/components/bo'.
 *
 *  - useList / useListState / useApiMutation / useResource: data layer (query keys ['bo', resource, ...])
 *  - DataTable + Column: server-paginated dense table
 *  - FormSheet: slide-over for create/edit; pair with react-hook-form + zod and `Field` from '@/components/ui/form'
 *  - useConfirm: promise-based confirm dialog; useToast: success/error toasts
 *  - StatCard, TrendChart, BarsChart, DonutChart: dashboards/reports
 *  - Can / useCan: show UI only when the permission (and module) is granted. The API enforces the same rules.
 */
export * from './access';
export * from './charts';
export * from './confirm';
export * from './data-table';
export * from './form-sheet';
export * from './states';
export * from './stat-card';
export * from './toast';
export * from './use-api';
