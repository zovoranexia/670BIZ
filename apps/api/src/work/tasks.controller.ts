import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { Audit, Ctx, RequirePermission, Validate } from '../common/decorators.js';
import { idParam } from '../common/pagination.js';
import { TasksService } from './tasks.service.js';
import { commentBody, commentParams, taskBoardQuery, taskCreate, taskListQuery, taskMoveBody, taskPatch } from './work.schemas.js';

@ApiTags('Work: tasks')
@Controller('work/tasks')
export class TasksController {
  constructor(private readonly tasks: TasksService) {}

  @Get()
  @RequirePermission('task:read')
  @Validate({ query: taskListQuery })
  list(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof taskListQuery>) {
    return this.tasks.list(ctx, q);
  }

  /** Kanban data: top-level tasks grouped by status, ordered by fractional position. Declared before `:id`. */
  @Get('board')
  @RequirePermission('task:read')
  @Validate({ query: taskBoardQuery })
  board(@Ctx() ctx: AuthContext, @Query() q: z.infer<typeof taskBoardQuery>) {
    return this.tasks.board(ctx, q);
  }

  @Post()
  @RequirePermission('task:create')
  @Validate({ body: taskCreate })
  @Audit('task.create', 'Task')
  create(@Ctx() ctx: AuthContext, @Body() b: z.infer<typeof taskCreate>) {
    return this.tasks.create(ctx, b);
  }

  @Get(':id')
  @RequirePermission('task:read')
  @Validate({ params: idParam })
  get(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    return this.tasks.get(ctx, id);
  }

  @Patch(':id')
  @RequirePermission('task:update')
  @Validate({ params: idParam, body: taskPatch })
  @Audit('task.update', 'Task')
  update(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof taskPatch>) {
    return this.tasks.update(ctx, id, b);
  }

  @Post(':id/move')
  @HttpCode(200)
  @RequirePermission('task:update')
  @Validate({ params: idParam, body: taskMoveBody })
  @Audit('task.move', 'Task')
  move(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof taskMoveBody>) {
    return this.tasks.move(ctx, id, b);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('task:delete')
  @Validate({ params: idParam })
  @Audit('task.delete', 'Task')
  async remove(@Ctx() ctx: AuthContext, @Param('id') id: string) {
    await this.tasks.remove(ctx, id);
  }

  @Post(':id/comments')
  @RequirePermission('task:update')
  @Validate({ params: idParam, body: commentBody })
  addComment(@Ctx() ctx: AuthContext, @Param('id') id: string, @Body() b: z.infer<typeof commentBody>) {
    return this.tasks.addComment(ctx, id, b);
  }

  @Delete(':id/comments/:commentId')
  @HttpCode(204)
  @RequirePermission('task:update')
  @Validate({ params: commentParams })
  async removeComment(@Ctx() ctx: AuthContext, @Param('id') id: string, @Param('commentId') commentId: string) {
    await this.tasks.removeComment(ctx, id, commentId);
  }
}
