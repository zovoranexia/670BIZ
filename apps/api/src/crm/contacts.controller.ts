import { Body, Controller, Delete, Get, Header, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { ContactsIoService } from './contacts-io.service.js';
import { ContactsService } from './contacts.service.js';
import { addressBody, addressPatch, contactAddressParams, contactCreate, contactExportQuery, contactImportBody, contactListQuery, contactUpdate, supplierCreate, customFieldBody, customFieldPatch, customFieldQuery, groupBody, groupPatch, interactionBody, interactionQuery } from './crm.schemas.js';
import { CustomFieldsService } from './custom-fields.service.js';
import { InteractionsService } from './interactions.service.js';

@ApiTags('CRM')
@Controller('crm')
export class ContactsController {
  constructor(
    private readonly contacts: ContactsService,
    private readonly customFields: CustomFieldsService,
    private readonly interactions: InteractionsService,
    private readonly io: ContactsIoService,
  ) {}

  // ------------------------------------------------------------------ contacts
  @Get('contacts')
  @RequirePermission('contact:read')
  @Validate({ query: contactListQuery })
  listContacts(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof contactListQuery>) {
    return this.contacts.list(ctx, q, 'contact');
  }

  @Get('contacts/export')
  @RequirePermission('contact:export')
  @Validate({ query: contactExportQuery })
  @Audit('contact.export', 'Contact')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="contacts.csv"')
  @Header('Cache-Control', 'no-store')
  exportContacts(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof contactExportQuery>) {
    return this.io.exportCsv(ctx, q);
  }

  @Post('contacts/import')
  @HttpCode(200)
  @RequirePermission('contact:create')
  @Validate({ body: contactImportBody })
  @Audit('contact.import', 'Contact')
  importContacts(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof contactImportBody>) {
    return this.io.importRows(ctx, b.rows, b.dryRun);
  }

  /** Members who can own contacts (the owner picker; user:read is not needed for this). */
  @Get('owners')
  @RequirePermission('contact:read')
  owners(@Ctx() ctx: AuthContext) {
    return this.io.owners(ctx);
  }

  @Get('contacts/:id')
  @RequirePermission('contact:read')
  @Validate({ params: idParam })
  profile(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.contacts.profile(ctx, id, 'contact');
  }

  @Post('contacts')
  @RequirePermission('contact:create')
  @Validate({ body: contactCreate })
  @Audit('contact.create', 'Contact')
  createContact(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof contactCreate>) {
    return this.contacts.create(ctx, b, 'contact');
  }

  @Patch('contacts/:id')
  @RequirePermission('contact:update')
  @Validate({ params: idParam, body: contactUpdate })
  @Audit('contact.update', 'Contact')
  updateContact(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof contactUpdate>) {
    return this.contacts.update(ctx, id, b, 'contact');
  }

  @Delete('contacts/:id')
  @HttpCode(204)
  @RequirePermission('contact:delete')
  @Validate({ params: idParam })
  @Audit('contact.delete', 'Contact')
  async deleteContact(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.contacts.remove(ctx, id, 'contact');
  }

  // ------------------------------------------------------------------ suppliers (supplier:* permissions)
  @Get('suppliers')
  @RequirePermission('supplier:read')
  @Validate({ query: contactListQuery })
  listSuppliers(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof contactListQuery>) {
    return this.contacts.list(ctx, q, 'supplier');
  }

  @Get('suppliers/:id')
  @RequirePermission('supplier:read')
  @Validate({ params: idParam })
  supplier(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.contacts.profile(ctx, id, 'supplier');
  }

  @Post('suppliers')
  @RequirePermission('supplier:create')
  @Validate({ body: supplierCreate })
  @Audit('supplier.create', 'Contact')
  createSupplier(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof supplierCreate>) {
    return this.contacts.create(ctx, b, 'supplier');
  }

  @Patch('suppliers/:id')
  @RequirePermission('supplier:update')
  @Validate({ params: idParam, body: contactUpdate })
  @Audit('supplier.update', 'Contact')
  updateSupplier(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof contactUpdate>) {
    return this.contacts.update(ctx, id, b, 'supplier');
  }

  @Delete('suppliers/:id')
  @HttpCode(204)
  @RequirePermission('supplier:delete')
  @Validate({ params: idParam })
  @Audit('supplier.delete', 'Contact')
  async deleteSupplier(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.contacts.remove(ctx, id, 'supplier');
  }

  // ------------------------------------------------------------------ addresses
  @Get('contacts/:id/addresses')
  @RequirePermission('contact:read')
  @Validate({ params: idParam })
  addresses(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.contacts.addresses(ctx, id);
  }

  @Post('contacts/:id/addresses')
  @RequirePermission('contact:update')
  @Validate({ params: idParam, body: addressBody })
  @Audit('contact.address_add', 'Contact')
  addAddress(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof addressBody>) {
    return this.contacts.addAddress(ctx, id, b);
  }

  @Patch('contacts/:id/addresses/:addressId')
  @RequirePermission('contact:update')
  @Validate({ params: contactAddressParams, body: addressPatch })
  @Audit('contact.address_update', 'Contact')
  updateAddress(@Ctx() ctx: AuthContext, @Param('id') id: string, @Param('addressId') addressId: string, @Body() b: z.infer<typeof addressPatch>) {
    return this.contacts.updateAddress(ctx, id, addressId, b);
  }

  @Delete('contacts/:id/addresses/:addressId')
  @HttpCode(204)
  @RequirePermission('contact:update')
  @Validate({ params: contactAddressParams })
  @Audit('contact.address_delete', 'Contact')
  async deleteAddress(@Ctx() ctx: AuthContext, @Param('id') id: string, @Param('addressId') addressId: string) {
    await this.contacts.removeAddress(ctx, id, addressId);
  }

  // ------------------------------------------------------------------ customer groups
  @Get('customer-groups')
  @RequirePermission('customer_group:read')
  groups(@Ctx() ctx: AuthContext) {
    return this.contacts.groups(ctx);
  }

  @Post('customer-groups')
  @RequirePermission('customer_group:manage')
  @Validate({ body: groupBody })
  @Audit('customer_group.create', 'CustomerGroup')
  createGroup(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof groupBody>) {
    return this.contacts.createGroup(ctx, b);
  }

  @Patch('customer-groups/:id')
  @RequirePermission('customer_group:manage')
  @Validate({ params: idParam, body: groupPatch })
  @Audit('customer_group.update', 'CustomerGroup')
  updateGroup(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof groupPatch>) {
    return this.contacts.updateGroup(ctx, id, b);
  }

  @Delete('customer-groups/:id')
  @HttpCode(204)
  @RequirePermission('customer_group:manage')
  @Validate({ params: idParam })
  @Audit('customer_group.delete', 'CustomerGroup')
  async deleteGroup(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.contacts.removeGroup(ctx, id);
  }

  // ------------------------------------------------------------------ custom-field definitions
  @Get('custom-fields')
  @RequirePermission('custom_field:read')
  @Validate({ query: customFieldQuery })
  listCustomFields(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof customFieldQuery>) {
    return this.customFields.list(ctx.orgId, q.entityType);
  }

  @Post('custom-fields')
  @RequirePermission('custom_field:manage')
  @Validate({ body: customFieldBody })
  @Audit('custom_field.create', 'CustomFieldDefinition')
  createCustomField(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof customFieldBody>) {
    return this.customFields.create(ctx.orgId, b);
  }

  @Patch('custom-fields/:id')
  @RequirePermission('custom_field:manage')
  @Validate({ params: idParam, body: customFieldPatch })
  @Audit('custom_field.update', 'CustomFieldDefinition')
  updateCustomField(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof customFieldPatch>) {
    return this.customFields.update(ctx.orgId, id, b);
  }

  @Delete('custom-fields/:id')
  @HttpCode(204)
  @RequirePermission('custom_field:manage')
  @Validate({ params: idParam })
  @Audit('custom_field.delete', 'CustomFieldDefinition')
  async deleteCustomField(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.customFields.remove(ctx.orgId, id);
  }

  // ------------------------------------------------------------------ interactions (contact or lead timeline)
  @Get('interactions')
  @RequirePermission('interaction:read')
  @Validate({ query: interactionQuery })
  listInteractions(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof interactionQuery>) {
    return this.interactions.list(ctx, q);
  }

  @Post('interactions')
  @RequirePermission('interaction:create')
  @Validate({ body: interactionBody })
  @Audit('interaction.create', 'Interaction')
  createInteraction(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof interactionBody>) {
    return this.interactions.create(ctx, b);
  }
}
