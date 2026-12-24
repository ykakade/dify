"""add agent follow latest version

Revision ID: b7d2f91c4e60
Revises: f4073687493a
Create Date: 2026-12-24 18:00:00.000000

"""

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision = "b7d2f91c4e60"
down_revision = "f4073687493a"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Add the opt-in version policy; existing Agents keep pinned conversations."""
    with op.batch_alter_table("agents", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column(
                "follow_latest_version",
                sa.Boolean(),
                server_default=sa.text("false"),
                nullable=False,
                comment=(
                    "Whether existing published conversations move to the active config snapshot on their next safe "
                    "turn. When false, each conversation keeps the snapshot it started with."
                ),
            )
        )


def downgrade() -> None:
    """Drop the policy. Conversations that already moved stay on their recorded version."""
    with op.batch_alter_table("agents", schema=None) as batch_op:
        batch_op.drop_column("follow_latest_version")
