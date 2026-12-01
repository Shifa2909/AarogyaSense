import { json, type RequestEvent } from '@sveltejs/kit';
import prisma from '$lib/server/prisma';
import { extractToken, verifyToken } from '$lib/server/auth';
import { sendAlert, formatAlertMessage, formatPhoneNumber, validatePhoneNumber } from '$lib/server/twilio-client';

// POST - Create and send an alert
export const POST = async ({ request }: RequestEvent) => {
	try {
		const token = extractToken(request.headers.get('Authorization'));
		if (!token) {
			return json({ error: 'Unauthorized' }, { status: 401 });
		}

		const payload = verifyToken(token);
		if (!payload) {
			return json({ error: 'Invalid token' }, { status: 401 });
		}

		const body = await request.json();
		const { caseId, level, message, channels } = body;

		// Validate required fields
		if (!caseId || !level || !message) {
			return json({ error: 'Missing required fields' }, { status: 400 });
		}

		// Get case
		const caseRecord = await prisma.case.findUnique({
			where: { id: caseId },
			include: { patient: true, user: true }
		});

		if (!caseRecord) {
			return json({ error: 'Case not found' }, { status: 404 });
		}

		// Automatically find ASHA worker
		const recipient = await prisma.user.findFirst({
			where: { role: 'ASHA' }
		});

		if (!recipient) {
			return json({ error: 'No ASHA worker found' }, { status: 404 });
		}

		console.log("Sending alert to:", recipient.name, recipient.phone);
		
		// Create alert record
		const alert = await prisma.alert.create({
			data: {
				caseId,
				userId: recipient.id,   // ✅ FIXED
				level,
				message,
				channels: JSON.stringify(channels || ['sms']),
				status: 'PENDING'
			}
		});

		let deliveryResult = null;

		if (recipient.phone && channels?.includes('sms')) {
			const formattedPhone = formatPhoneNumber(recipient.phone);

			if (validatePhoneNumber(formattedPhone)) {
				deliveryResult = await sendAlert(
					formattedPhone,
					message,
					level.toLowerCase() as any
				);

				await prisma.alert.update({
					where: { id: alert.id },
					data: {
						status: deliveryResult.success ? 'SENT' : 'FAILED',
						sentAt: deliveryResult.success ? new Date() : null,
						failureReason: deliveryResult.error
					}
				});
			}
		}

		await prisma.auditLog.create({
			data: {
				userId: payload.userId,
				action: 'CREATE_ALERT',
				resource: 'ALERT',
				resourceId: alert.id,
				outcome: deliveryResult?.success ? 'SUCCESS' : 'FAILED',
				details: JSON.stringify({ caseId, level })
			}
		});

		return json({ alert, delivery: deliveryResult }, { status: 201 });

	} catch (error) {
		console.error('Create alert error:', error);
		return json({ error: 'Internal server error' }, { status: 500 });
	}
};
