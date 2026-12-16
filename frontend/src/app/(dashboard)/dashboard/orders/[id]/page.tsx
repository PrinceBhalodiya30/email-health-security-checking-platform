"use client";

import { useParams } from "next/navigation";
import { OrderDetailView } from "@/features/done-for-you/components/order-detail";

export default function OrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <OrderDetailView orderId={id} />;
}
