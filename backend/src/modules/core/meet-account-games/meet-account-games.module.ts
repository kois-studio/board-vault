import { Module } from '@nestjs/common'

import { CacheModule } from '../../common/cache/cache.module.js'
import { DatabaseModule } from '../../common/database/database.module.js'

import { MeetAccountGamesService } from './meet-account-games.service.js'

// Reads only. The /meetAccountGames write routes are gone: nothing had called them since the app moved
// to the /sessions routes, which check who may change a night and when.
@Module({
    imports: [CacheModule, DatabaseModule],
    providers: [MeetAccountGamesService],
    exports: [MeetAccountGamesService],
})
export class MeetAccountGamesModule {}
