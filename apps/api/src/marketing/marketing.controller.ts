import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { CampaignsService } from './campaigns.service.js';
import { audiencePreviewBody, campaignCreate, campaignListQuery, campaignPatch, previewBody, recipientListQuery, sendBody, templateCreate, templateListQuery, templatePatch, testSendBody } from './marketing.schemas.js';
import { TemplatesService } from './templates.service.js';

@ApiTags('Marketing')
@Controller('marketing')
export class MarketingController {
  constructor(
    private readonly templates: TemplatesService,
    private readonly campaigns: CampaignsService,
  ) {}

  @Get('capabilities')
  @RequirePermission('campaign:read')
  capabilities() {
    return this.templates.capabilities();
  }

  // ------------------------------------------------------------------ templates
  @Get('templates')
  @RequirePermission('message_template:read')
  @Validate({ query: templateListQuery })
  listTemplates(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof templateListQuery>) {
    return this.templates.list(ctx, q);
  }

  @Post('templates/preview')
  @HttpCode(200)
  @RequirePermission('message_template:read')
  @Validate({ body: previewBody })
  previewTemplate(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof previewBody>) {
    return this.templates.preview(ctx, b);
  }

  @Post('templates/test-send')
  @HttpCode(200)
  @RequirePermission('message_template:manage')
  @Validate({ body: testSendBody })
  @Audit('message_template.test_send', 'MessageTemplate')
  testSend(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof testSendBody>) {
    return this.templates.testSend(ctx, b);
  }

  @Get('templates/:id')
  @RequirePermission('message_template:read')
  @Validate({ params: idParam })
  getTemplate(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.templates.get(ctx, id);
  }

  @Post('templates')
  @RequirePermission('message_template:manage')
  @Validate({ body: templateCreate })
  @Audit('message_template.create', 'MessageTemplate')
  createTemplate(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof templateCreate>) {
    return this.templates.create(ctx, b);
  }

  @Patch('templates/:id')
  @RequirePermission('message_template:manage')
  @Validate({ params: idParam, body: templatePatch })
  @Audit('message_template.update', 'MessageTemplate')
  updateTemplate(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof templatePatch>) {
    return this.templates.update(ctx, id, b);
  }

  @Delete('templates/:id')
  @HttpCode(204)
  @RequirePermission('message_template:manage')
  @Validate({ params: idParam })
  @Audit('message_template.delete', 'MessageTemplate')
  async deleteTemplate(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.templates.remove(ctx, id);
  }

  // ------------------------------------------------------------------ campaigns
  @Get('campaigns')
  @RequirePermission('campaign:read')
  @Validate({ query: campaignListQuery })
  listCampaigns(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof campaignListQuery>) {
    return this.campaigns.list(ctx, q);
  }

  @Post('campaigns/audience-preview')
  @HttpCode(200)
  @RequirePermission('campaign:read')
  @Validate({ body: audiencePreviewBody })
  audiencePreview(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof audiencePreviewBody>) {
    return this.campaigns.audiencePreview(ctx, b);
  }

  @Get('campaigns/:id')
  @RequirePermission('campaign:read')
  @Validate({ params: idParam })
  getCampaign(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.campaigns.get(ctx, id);
  }

  @Get('campaigns/:id/recipients')
  @RequirePermission('campaign:read')
  @Validate({ params: idParam, query: recipientListQuery })
  recipients(@Ctx() ctx: AuthContext, @Param('id') id: string, @Query() q: z.infer<typeof recipientListQuery>) {
    return this.campaigns.recipients(ctx, id, q);
  }

  @Post('campaigns')
  @RequirePermission('campaign:create')
  @Validate({ body: campaignCreate })
  @Audit('campaign.create', 'Campaign')
  createCampaign(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof campaignCreate>) {
    return this.campaigns.create(ctx, b);
  }

  @Patch('campaigns/:id')
  @RequirePermission('campaign:update')
  @Validate({ params: idParam, body: campaignPatch })
  @Audit('campaign.update', 'Campaign')
  updateCampaign(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof campaignPatch>) {
    return this.campaigns.update(ctx, id, b);
  }

  @Delete('campaigns/:id')
  @HttpCode(204)
  @RequirePermission('campaign:delete')
  @Validate({ params: idParam })
  @Audit('campaign.delete', 'Campaign')
  async deleteCampaign(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.campaigns.remove(ctx, id);
  }

  @Post('campaigns/:id/duplicate')
  @RequirePermission('campaign:create')
  @Validate({ params: idParam })
  @Audit('campaign.duplicate', 'Campaign')
  duplicate(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.campaigns.duplicate(ctx, id);
  }

  @Post('campaigns/:id/send')
  @HttpCode(200)
  @RequirePermission('campaign:send')
  @Validate({ params: idParam, body: sendBody })
  @Audit('campaign.send', 'Campaign')
  send(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof sendBody>) {
    return this.campaigns.send(ctx, id, b.scheduledAt);
  }

  @Post('campaigns/:id/unschedule')
  @HttpCode(200)
  @RequirePermission('campaign:update')
  @Validate({ params: idParam })
  @Audit('campaign.unschedule', 'Campaign')
  unschedule(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.campaigns.unschedule(ctx, id);
  }
}
