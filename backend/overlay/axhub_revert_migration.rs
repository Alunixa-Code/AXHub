impl LocalThreadStore {
    pub(super) async fn prepare_axhub_revert_history(
        &self,
        thread_id: ThreadId,
    ) -> ThreadStoreResult<()> {
        let current = super::thread_rollout_resolver::resolve_current(self, thread_id)
            .await?
            .ok_or(ThreadStoreError::ThreadNotFound { thread_id })?;
        let metadata = codex_rollout::read_session_meta_line(current.path.as_path())
            .await
            .map_err(migration_error)?;
        if metadata.meta.history_mode == ThreadHistoryMode::Paginated {
            return Ok(());
        }

        // Reuse the journaled canonicalizer before revert acquires its writer locks.
        let report = self
            .migrate_rollouts_with_progress_for_trigger(
                RolloutMigrationOptions {
                    mode: RolloutMigrationMode::Apply,
                    thread_ids: vec![thread_id],
                    max_mib_per_second: None,
                },
                |_| {},
                RolloutMigrationTrigger::Manual,
                RolloutMigrationPaths::Known(vec![current.path]),
            )
            .await?;
        for outcome in report.outcomes {
            if outcome.thread_id != Some(thread_id) {
                continue;
            }
            return match outcome.status {
                RolloutMigrationStatus::Migrated | RolloutMigrationStatus::AlreadyPaginated => {
                    Ok(())
                }
                RolloutMigrationStatus::SkippedBusy => Err(ThreadStoreError::Conflict {
                    message: outcome.message.unwrap_or_else(|| {
                        format!("thread {thread_id} history is busy; retry editing")
                    }),
                }),
                _ => Err(ThreadStoreError::Internal {
                    message: format!(
                        "could not prepare legacy history for editing: {}",
                        outcome.message.unwrap_or_else(|| format!("{:?}", outcome.status))
                    ),
                }),
            };
        }
        Err(ThreadStoreError::ThreadNotFound { thread_id })
    }
}
