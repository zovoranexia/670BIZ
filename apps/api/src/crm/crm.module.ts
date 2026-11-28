import { Module } from '@nestjs/common';
import { ContactsIoService } from './contacts-io.service.js';
import { ContactsController } from './contacts.controller.js';
import { ContactsService } from './contacts.service.js';
import { CustomFieldsService } from './custom-fields.service.js';
import { InteractionsService } from './interactions.service.js';
import { LeadsController } from './leads.controller.js';
import { LeadsService } from './leads.service.js';

/** Contacts (customers + suppliers), addresses, groups, custom fields, leads pipeline, interactions. */
@Module({
  controllers: [ContactsController, LeadsController],
  providers: [ContactsService, ContactsIoService, CustomFieldsService, InteractionsService, LeadsService],
  exports: [ContactsService, CustomFieldsService],
})
export class CrmModule {}
