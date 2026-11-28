import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AccountingModule } from './accounting/accounting.module.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { AuditInterceptor } from './common/audit.interceptor.js';
import { CommonModule } from './common/common.module.js';
import { AllExceptionsFilter } from './common/exception.filter.js';
import { DemoReadOnlyGuard, JwtAuthGuard, OrganizationGuard, PermissionsGuard } from './common/guards.js';
import { ValidationInterceptor } from './common/validation.interceptor.js';
import { ENV, loadEnv, type Env } from './config/env.js';
import { HealthController } from './health/health.controller.js';
import { FEATURE_MODULES } from './modules.js';

@Module({
  imports: [
    CommonModule,
    JwtModule.registerAsync({
      global: true,
      inject: [ENV],
      useFactory: (env: Env) => ({ secret: env.JWT_ACCESS_SECRET, signOptions: { expiresIn: env.JWT_ACCESS_TTL as never, algorithm: 'HS256' }, verifyOptions: { algorithms: ['HS256'] } }),
    }),
    ThrottlerModule.forRootAsync({
      useFactory: () => {
        const env = loadEnv();
        return { throttlers: [{ ttl: env.THROTTLE_TTL_SECONDS * 1000, limit: env.THROTTLE_LIMIT }], skipIf: () => env.NODE_ENV === 'test' };
      },
    }),
    AccountingModule,
    ...FEATURE_MODULES,
  ],
  controllers: [HealthController, AuthController],
  providers: [
    AuthService,
    // Order matters: throttle -> authenticate -> resolve tenant -> authorize.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: DemoReadOnlyGuard },
    { provide: APP_GUARD, useClass: OrganizationGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_INTERCEPTOR, useClass: ValidationInterceptor },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
