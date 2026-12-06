from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("social", "0013_scale_live_audience"),
    ]

    operations = [
        migrations.AddField(
            model_name="livestream",
            name="media_ready",
            field=models.BooleanField(db_index=True, default=False),
        ),
    ]
