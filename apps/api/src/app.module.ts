import { Module } from '@nestjs/common';
import { DbModule } from './db/db.module';
import { HealthController } from './health/health.controller';
import { ListingsController } from './listings/listings.controller';
import { SeoController } from './listings/seo.controller';

@Module({ imports: [DbModule], controllers: [HealthController, ListingsController, SeoController] })
export class AppModule {}
