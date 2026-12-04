from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("marketplace", "0008_giftevent_order_marketplaceorder_gift_recipient_and_more"),
    ]

    operations = [
        migrations.AddField(
            model_name="giftevent",
            name="social_post_id",
            field=models.PositiveBigIntegerField(blank=True, db_index=True, null=True),
        ),
        migrations.AddField(
            model_name="marketplaceorder",
            name="gift_post_id",
            field=models.PositiveBigIntegerField(blank=True, db_index=True, null=True),
        ),
    ]
