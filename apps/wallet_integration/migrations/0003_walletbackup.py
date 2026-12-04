from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ("wallet_integration", "0002_rename_challenge_index"),
    ]

    operations = [
        migrations.CreateModel(
            name="WalletBackup",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("address", models.CharField(max_length=56)),
                ("kdf", models.CharField(max_length=32)),
                ("iterations", models.PositiveIntegerField()),
                ("cipher", models.CharField(max_length=32)),
                ("salt", models.CharField(max_length=64)),
                ("iv", models.CharField(max_length=32)),
                ("ciphertext", models.TextField()),
                ("updated_at", models.DateTimeField(auto_now=True)),
                ("user", models.OneToOneField(on_delete=django.db.models.deletion.CASCADE, related_name="nsat_wallet_backup", to=settings.AUTH_USER_MODEL)),
            ],
            options={"db_table": "wallet_backups"},
        ),
    ]
