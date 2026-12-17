import { Module } from '@nestjs/common';
import { DbModule } from './db/db.module';
import { HealthController } from './health/health.controller';
import { ListingsController } from './listings/listings.controller';

@Module({ imports: [DbModule], controllers: [HealthController, ListingsController] })
export class AppModule {}
