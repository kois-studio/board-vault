import { Module } from '@nestjs/common'

import { CacheModule } from '../../common/cache/cache.module.js'
import { DatabaseModule } from '../../common/database/database.module.js'
import { GameTitlesModule } from '../../core/game-titles/game-titles.module.js'
import { GamesModule } from '../../core/games/games.module.js'
import { MeetAccountGamesModule } from '../../core/meet-account-games/meet-account-games.module.js'
import { MeetsModule } from '../../core/meets/meets.module.js'
import { UsersModule } from '../../core/users/users.module.js'

import { PlayController } from './play.controller.js'
import { PlayService } from './play.service.js'

@Module({
    imports: [CacheModule, DatabaseModule, UsersModule, GamesModule, MeetsModule, MeetAccountGamesModule, GameTitlesModule],
    providers: [PlayService],
    exports: [PlayService],
    controllers: [PlayController],
})
export class PlayModule {}
