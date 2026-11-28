import en from '../messages/en.json';
import bo_common from '../messages/bo/common/en.json';
import bo_dashboard from '../messages/bo/dashboard/en.json';
import bo_accounting from '../messages/bo/accounting/en.json';
import bo_sales from '../messages/bo/sales/en.json';
import bo_pos from '../messages/bo/pos/en.json';
import bo_inventory from '../messages/bo/inventory/en.json';
import bo_purchases from '../messages/bo/purchases/en.json';
import bo_crm from '../messages/bo/crm/en.json';
import bo_marketing from '../messages/bo/marketing/en.json';
import bo_portal from '../messages/bo/portal/en.json';
import bo_work from '../messages/bo/work/en.json';
import bo_support from '../messages/bo/support/en.json';
import bo_kb from '../messages/bo/kb/en.json';
import bo_hr from '../messages/bo/hr/en.json';
import bo_payroll from '../messages/bo/payroll/en.json';
import bo_settings from '../messages/bo/settings/en.json';
import bo_logs from '../messages/bo/logs/en.json';
import bo_platform from '../messages/bo/platform/en.json';

declare module 'next-intl' {
  interface AppConfig {
    Messages: typeof en & {
      bo: {
      common: typeof bo_common;
      dashboard: typeof bo_dashboard;
      accounting: typeof bo_accounting;
      sales: typeof bo_sales;
      pos: typeof bo_pos;
      inventory: typeof bo_inventory;
      purchases: typeof bo_purchases;
      crm: typeof bo_crm;
      marketing: typeof bo_marketing;
      portal: typeof bo_portal;
      work: typeof bo_work;
      support: typeof bo_support;
      kb: typeof bo_kb;
      hr: typeof bo_hr;
      payroll: typeof bo_payroll;
      settings: typeof bo_settings;
      logs: typeof bo_logs;
      platform: typeof bo_platform;
      };
    };
  }
}
