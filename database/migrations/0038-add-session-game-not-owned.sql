-- "Not ours" for a game played on a night (#382): a finished night's page asks
-- the people who were there who owns a played game that nobody in the group
-- has on a shelf. Anyone who was there can answer that it was nobody's in the
-- group (a café's game, a borrowed one), and the question stops for that game
-- on that night, for everyone. One answer per night and game; it remembers who
-- gave it. It goes with its night and its game; like who brought a game
-- (0021), the answer stays with the group if that account is ever removed.
--
-- Additive: a new table. The session page reads it with the night, so migrate
-- first and then deploy; /health/ready reports schema: down until then.
--
-- Rollback: DROP TABLE MeetGameNotOwned; (only the session page reads it).

CREATE TABLE MeetGameNotOwned (
    meetId INTEGER NOT NULL,
    gameId INTEGER NOT NULL,
    accountId INTEGER,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (meetId, gameId),
    FOREIGN KEY (meetId) REFERENCES Meet(id) ON DELETE CASCADE,
    FOREIGN KEY (gameId) REFERENCES Game(id) ON DELETE CASCADE,
    FOREIGN KEY (accountId) REFERENCES Account(id) ON DELETE SET NULL
);
