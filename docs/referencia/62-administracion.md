---
title: "Administración (API)"
sidebar_label: "Administración"
description: "Clientes, licencias, consumo y usuarios para quien tiene el rol de administrador (pieza admin), sin la master key."
tipo: referencia
sidebar_position: 62
generado: zen generate docs
---

# Administración

Clientes, licencias, consumo y usuarios para quien tiene el rol de administrador (pieza admin), sin la master key.

:::note
Pieza opcional: estas rutas se montan con `features.admin: true` en `zen.config.ts`.
:::

| Operación                                                                                                           | Ruta                                                                             | Acceso  |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------- |
| [Lista los servicios de IA que puede tener un cliente](#get-admin-ai-services)                                      | `GET /admin/ai/services`                                                         | Usuario |
| [Lista las apps del catálogo con sus releases](#get-admin-apps)                                                     | `GET /admin/apps`                                                                | Usuario |
| [Crea una app en el catálogo](#post-admin-apps)                                                                     | `POST /admin/apps`                                                               | Usuario |
| [Cambia una app del catálogo](#put-admin-apps)                                                                      | `PUT /admin/apps`                                                                | Usuario |
| [Crea una release](#post-admin-apps-releases)                                                                       | `POST /admin/apps/releases`                                                      | Usuario |
| [Publica una release y cambia su despliegue, versión mínima o notas](#put-admin-apps-releases-releaseid)            | `PUT /admin/apps/releases/{releaseId}`                                           | Usuario |
| [Retira una release](#delete-admin-apps-releases-releaseid)                                                         | `DELETE /admin/apps/releases/{releaseId}`                                        | Usuario |
| [Qué ha hecho el equipo por /admin, con la comprobación de cada firma](#get-admin-audit)                            | `GET /admin/audit`                                                               | Usuario |
| [Lista las automatizaciones](#get-admin-automations)                                                                | `GET /admin/automations`                                                         | Usuario |
| [Crea una automatización del CRM](#post-admin-automations)                                                          | `POST /admin/automations`                                                        | Usuario |
| [Lee una automatización](#get-admin-automations-objectid)                                                           | `GET /admin/automations/{objectId}`                                              | Usuario |
| [Cambia una automatización, o la enciende y la apaga](#put-admin-automations-objectid)                              | `PUT /admin/automations/{objectId}`                                              | Usuario |
| [Borra una automatización editable](#delete-admin-automations-objectid)                                             | `DELETE /admin/automations/{objectId}`                                           | Usuario |
| [Historial de una automatización](#get-admin-automations-objectid-runs)                                             | `GET /admin/automations/{objectId}/runs`                                         | Usuario |
| [A quién puede nombrar una automatización](#get-admin-automations-people)                                           | `GET /admin/automations/people`                                                  | Usuario |
| [Busca a quién suscribir, por su nombre o su email](#get-admin-billing-people)                                      | `GET /admin/billing/people`                                                      | Usuario |
| [Lista los precios a los que se puede suscribir a alguien](#get-admin-billing-prices)                               | `GET /admin/billing/prices`                                                      | Usuario |
| [Lista las suscripciones, con el nombre de cada persona](#get-admin-billing-subscriptions)                          | `GET /admin/billing/subscriptions`                                               | Usuario |
| [Suscribe a una persona a un precio](#post-admin-billing-subscriptions)                                             | `POST /admin/billing/subscriptions`                                              | Usuario |
| [Cancela una suscripción al acabar el periodo pagado](#post-admin-billing-subscriptions-subscriptionid-cancel)      | `POST /admin/billing/subscriptions/{subscriptionId}/cancel`                      | Usuario |
| [Las últimas facturas de quien tiene una suscripción](#get-admin-billing-subscriptions-subscriptionid-invoices)     | `GET /admin/billing/subscriptions/{subscriptionId}/invoices`                     | Usuario |
| [Devuelve dinero de una factura pagada](#post-admin-billing-subscriptions-subscriptionid-invoices-invoiceid-refund) | `POST /admin/billing/subscriptions/{subscriptionId}/invoices/{invoiceId}/refund` | Usuario |
| [Pasa una suscripción a otro precio](#post-admin-billing-subscriptions-subscriptionid-price)                        | `POST /admin/billing/subscriptions/{subscriptionId}/price`                       | Usuario |
| [Lista las categorías del foro](#get-admin-community-categories)                                                    | `GET /admin/community/categories`                                                | Usuario |
| [Crea una categoría del foro](#post-admin-community-categories)                                                     | `POST /admin/community/categories`                                               | Usuario |
| [Cambia una categoría del foro](#put-admin-community-categories-objectid)                                           | `PUT /admin/community/categories/{objectId}`                                     | Usuario |
| [Busca a quién dar acceso, por su nombre o su email](#get-admin-community-people)                                   | `GET /admin/community/people`                                                    | Usuario |
| [Lista los artículos del blog, de cualquier autor](#get-admin-community-posts)                                      | `GET /admin/community/posts`                                                     | Usuario |
| [Lee un artículo del blog, con su texto](#get-admin-community-posts-objectid)                                       | `GET /admin/community/posts/{objectId}`                                          | Usuario |
| [Publica, retira o hace de pago un artículo](#put-admin-community-posts-objectid)                                   | `PUT /admin/community/posts/{objectId}`                                          | Usuario |
| [Borra un artículo del blog](#delete-admin-community-posts-objectid)                                                | `DELETE /admin/community/posts/{objectId}`                                       | Usuario |
| [A quién se ha dado acceso al contenido de pago](#get-admin-community-premium)                                      | `GET /admin/community/premium`                                                   | Usuario |
| [Da a una persona acceso al contenido de pago](#put-admin-community-premium-userid)                                 | `PUT /admin/community/premium/{userId}`                                          | Usuario |
| [Quita a una persona el acceso que se le dio](#delete-admin-community-premium-userid)                               | `DELETE /admin/community/premium/{userId}`                                       | Usuario |
| [Borra una respuesta](#delete-admin-community-replies-objectid)                                                     | `DELETE /admin/community/replies/{objectId}`                                     | Usuario |
| [Lista los hilos del foro, los de categorías privadas también](#get-admin-community-threads)                        | `GET /admin/community/threads`                                                   | Usuario |
| [Lee un hilo, sin sus respuestas](#get-admin-community-threads-objectid)                                            | `GET /admin/community/threads/{objectId}`                                        | Usuario |
| [Cierra, abre, fija o hace de pago un hilo](#put-admin-community-threads-objectid)                                  | `PUT /admin/community/threads/{objectId}`                                        | Usuario |
| [Borra un hilo con sus respuestas](#delete-admin-community-threads-objectid)                                        | `DELETE /admin/community/threads/{objectId}`                                     | Usuario |
| [Las respuestas de un hilo, por páginas](#get-admin-community-threads-objectid-replies)                             | `GET /admin/community/threads/{objectId}/replies`                                | Usuario |
| [Lista las empresas](#get-admin-crm-accounts)                                                                       | `GET /admin/crm/accounts`                                                        | Usuario |
| [Crea una empresa](#post-admin-crm-accounts)                                                                        | `POST /admin/crm/accounts`                                                       | Usuario |
| [Lee una empresa](#get-admin-crm-accounts-objectid)                                                                 | `GET /admin/crm/accounts/{objectId}`                                             | Usuario |
| [Cambia una empresa](#put-admin-crm-accounts-objectid)                                                              | `PUT /admin/crm/accounts/{objectId}`                                             | Usuario |
| [Borra una empresa](#delete-admin-crm-accounts-objectid)                                                            | `DELETE /admin/crm/accounts/{objectId}`                                          | Usuario |
| [Lista las actividades](#get-admin-crm-activities)                                                                  | `GET /admin/crm/activities`                                                      | Usuario |
| [Crea una actividad](#post-admin-crm-activities)                                                                    | `POST /admin/crm/activities`                                                     | Usuario |
| [Lee una actividad](#get-admin-crm-activities-objectid)                                                             | `GET /admin/crm/activities/{objectId}`                                           | Usuario |
| [Cambia una actividad](#put-admin-crm-activities-objectid)                                                          | `PUT /admin/crm/activities/{objectId}`                                           | Usuario |
| [Borra una actividad](#delete-admin-crm-activities-objectid)                                                        | `DELETE /admin/crm/activities/{objectId}`                                        | Usuario |
| [Lista los contactos](#get-admin-crm-contacts)                                                                      | `GET /admin/crm/contacts`                                                        | Usuario |
| [Crea un contacto](#post-admin-crm-contacts)                                                                        | `POST /admin/crm/contacts`                                                       | Usuario |
| [Lee un contacto](#get-admin-crm-contacts-objectid)                                                                 | `GET /admin/crm/contacts/{objectId}`                                             | Usuario |
| [Cambia un contacto](#put-admin-crm-contacts-objectid)                                                              | `PUT /admin/crm/contacts/{objectId}`                                             | Usuario |
| [Borra un contacto](#delete-admin-crm-contacts-objectid)                                                            | `DELETE /admin/crm/contacts/{objectId}`                                          | Usuario |
| [Lista las oportunidades](#get-admin-crm-deals)                                                                     | `GET /admin/crm/deals`                                                           | Usuario |
| [Crea una oportunidad](#post-admin-crm-deals)                                                                       | `POST /admin/crm/deals`                                                          | Usuario |
| [Lee una oportunidad](#get-admin-crm-deals-objectid)                                                                | `GET /admin/crm/deals/{objectId}`                                                | Usuario |
| [Cambia una oportunidad](#put-admin-crm-deals-objectid)                                                             | `PUT /admin/crm/deals/{objectId}`                                                | Usuario |
| [Borra una oportunidad](#delete-admin-crm-deals-objectid)                                                           | `DELETE /admin/crm/deals/{objectId}`                                             | Usuario |
| [Lista los leads](#get-admin-crm-leads)                                                                             | `GET /admin/crm/leads`                                                           | Usuario |
| [Crea un lead](#post-admin-crm-leads)                                                                               | `POST /admin/crm/leads`                                                          | Usuario |
| [Lee un lead](#get-admin-crm-leads-objectid)                                                                        | `GET /admin/crm/leads/{objectId}`                                                | Usuario |
| [Cambia un lead](#put-admin-crm-leads-objectid)                                                                     | `PUT /admin/crm/leads/{objectId}`                                                | Usuario |
| [Borra un lead](#delete-admin-crm-leads-objectid)                                                                   | `DELETE /admin/crm/leads/{objectId}`                                             | Usuario |
| [Convierte un lead en oportunidad](#post-admin-crm-leads-objectid-convert)                                          | `POST /admin/crm/leads/{objectId}/convert`                                       | Usuario |
| [Puntúa un lead](#post-admin-crm-leads-objectid-qualify)                                                            | `POST /admin/crm/leads/{objectId}/qualify`                                       | Usuario |
| [Quién puede llevar un registro del CRM](#get-admin-crm-people)                                                     | `GET /admin/crm/people`                                                          | Usuario |
| [Oportunidades por etapa, con un total por moneda](#get-admin-crm-pipeline-summary)                                 | `GET /admin/crm/pipeline/summary`                                                | Usuario |
| [Lista los equipos de todos los usuarios, por cliente, usuario o app](#get-admin-devices)                           | `GET /admin/devices`                                                             | Usuario |
| [Manda a un equipo una orden de actualización de una app](#post-admin-devices-deviceobjectid-update)                | `POST /admin/devices/{deviceObjectId}/update`                                    | Usuario |
| [Lista los empleados](#get-admin-erp-employees)                                                                     | `GET /admin/erp/employees`                                                       | Usuario |
| [Crea un empleado](#post-admin-erp-employees)                                                                       | `POST /admin/erp/employees`                                                      | Usuario |
| [Lee un empleado](#get-admin-erp-employees-objectid)                                                                | `GET /admin/erp/employees/{objectId}`                                            | Usuario |
| [Cambia un empleado](#put-admin-erp-employees-objectid)                                                             | `PUT /admin/erp/employees/{objectId}`                                            | Usuario |
| [Lista las facturas](#get-admin-erp-invoices)                                                                       | `GET /admin/erp/invoices`                                                        | Usuario |
| [Crea una factura](#post-admin-erp-invoices)                                                                        | `POST /admin/erp/invoices`                                                       | Usuario |
| [Lee una factura](#get-admin-erp-invoices-objectid)                                                                 | `GET /admin/erp/invoices/{objectId}`                                             | Usuario |
| [Cambia una factura](#put-admin-erp-invoices-objectid)                                                              | `PUT /admin/erp/invoices/{objectId}`                                             | Usuario |
| [Registra un cobro de una factura](#post-admin-erp-invoices-objectid-payment)                                       | `POST /admin/erp/invoices/{objectId}/payment`                                    | Usuario |
| [Lista los cobros y devoluciones de una factura](#get-admin-erp-invoices-objectid-payments)                         | `GET /admin/erp/invoices/{objectId}/payments`                                    | Usuario |
| [Registra una devolución, hasta lo cobrado](#post-admin-erp-invoices-objectid-refund)                               | `POST /admin/erp/invoices/{objectId}/refund`                                     | Usuario |
| [Marca una factura como enviada](#post-admin-erp-invoices-objectid-status)                                          | `POST /admin/erp/invoices/{objectId}/status`                                     | Usuario |
| [Entradas, salidas, ajustes y traspasos del stock, el más reciente primero](#get-admin-erp-movements)               | `GET /admin/erp/movements`                                                       | Usuario |
| [Lista los pedidos](#get-admin-erp-orders)                                                                          | `GET /admin/erp/orders`                                                          | Usuario |
| [Crea un pedido](#post-admin-erp-orders)                                                                            | `POST /admin/erp/orders`                                                         | Usuario |
| [Lee un pedido](#get-admin-erp-orders-objectid)                                                                     | `GET /admin/erp/orders/{objectId}`                                               | Usuario |
| [Cambia un pedido](#put-admin-erp-orders-objectid)                                                                  | `PUT /admin/erp/orders/{objectId}`                                               | Usuario |
| [Cumple un pedido aprobado](#post-admin-erp-orders-objectid-fulfill)                                                | `POST /admin/erp/orders/{objectId}/fulfill`                                      | Usuario |
| [Aprueba, devuelve a borrador o cancela un pedido](#post-admin-erp-orders-objectid-status)                          | `POST /admin/erp/orders/{objectId}/status`                                       | Usuario |
| [Lista los productos y su stock](#get-admin-erp-products)                                                           | `GET /admin/erp/products`                                                        | Usuario |
| [Crea un producto](#post-admin-erp-products)                                                                        | `POST /admin/erp/products`                                                       | Usuario |
| [Lee un producto](#get-admin-erp-products-objectid)                                                                 | `GET /admin/erp/products/{objectId}`                                             | Usuario |
| [Cambia un producto](#put-admin-erp-products-objectid)                                                              | `PUT /admin/erp/products/{objectId}`                                             | Usuario |
| [Borra un producto](#delete-admin-erp-products-objectid)                                                            | `DELETE /admin/erp/products/{objectId}`                                          | Usuario |
| [Suma o resta unidades de un producto, con su motivo](#post-admin-erp-products-objectid-stock)                      | `POST /admin/erp/products/{objectId}/stock`                                      | Usuario |
| [Pasa unidades de un producto de un almacén a otro](#post-admin-erp-products-objectid-transfer)                     | `POST /admin/erp/products/{objectId}/transfer`                                   | Usuario |
| [Lo que hay de un producto en cada almacén](#get-admin-erp-products-objectid-warehouses)                            | `GET /admin/erp/products/{objectId}/warehouses`                                  | Usuario |
| [Lista las series de números de pedidos y facturas, con su siguiente número](#get-admin-erp-series)                 | `GET /admin/erp/series`                                                          | Usuario |
| [Crea una serie de números](#post-admin-erp-series)                                                                 | `POST /admin/erp/series`                                                         | Usuario |
| [Cambia una serie](#put-admin-erp-series-objectid)                                                                  | `PUT /admin/erp/series/{objectId}`                                               | Usuario |
| [Lista los proveedores](#get-admin-erp-suppliers)                                                                   | `GET /admin/erp/suppliers`                                                       | Usuario |
| [Crea un proveedor](#post-admin-erp-suppliers)                                                                      | `POST /admin/erp/suppliers`                                                      | Usuario |
| [Lee un proveedor](#get-admin-erp-suppliers-objectid)                                                               | `GET /admin/erp/suppliers/{objectId}`                                            | Usuario |
| [Cambia un proveedor](#put-admin-erp-suppliers-objectid)                                                            | `PUT /admin/erp/suppliers/{objectId}`                                            | Usuario |
| [Borra un proveedor](#delete-admin-erp-suppliers-objectid)                                                          | `DELETE /admin/erp/suppliers/{objectId}`                                         | Usuario |
| [Lista los almacenes](#get-admin-erp-warehouses)                                                                    | `GET /admin/erp/warehouses`                                                      | Usuario |
| [Crea un almacén](#post-admin-erp-warehouses)                                                                       | `POST /admin/erp/warehouses`                                                     | Usuario |
| [Lee un almacén](#get-admin-erp-warehouses-objectid)                                                                | `GET /admin/erp/warehouses/{objectId}`                                           | Usuario |
| [Cambia un almacén](#put-admin-erp-warehouses-objectid)                                                             | `PUT /admin/erp/warehouses/{objectId}`                                           | Usuario |
| [Los productos que hay en un almacén](#get-admin-erp-warehouses-objectid-stock)                                     | `GET /admin/erp/warehouses/{objectId}/stock`                                     | Usuario |
| [Lista las licencias](#get-admin-licenses)                                                                          | `GET /admin/licenses`                                                            | Usuario |
| [Da una licencia](#post-admin-licenses)                                                                             | `POST /admin/licenses`                                                           | Usuario |
| [Cambia, suspende o revoca una licencia](#put-admin-licenses-id)                                                    | `PUT /admin/licenses/{id}`                                                       | Usuario |
| [Lista las micro-apps y sus planes](#get-admin-licenses-apps)                                                       | `GET /admin/licenses/apps`                                                       | Usuario |
| [Lee el registro del servidor](#get-admin-logs)                                                                     | `GET /admin/logs`                                                                | Usuario |
| [Quién soy](#get-admin-me)                                                                                          | `GET /admin/me`                                                                  | Usuario |
| [Lee un plan](#get-admin-plans-app-plan)                                                                            | `GET /admin/plans/{app}/{plan}`                                                  | Usuario |
| [Cambia los límites de un plan](#put-admin-plans-app-plan)                                                          | `PUT /admin/plans/{app}/{plan}`                                                  | Usuario |
| [Devuelve un plan a lo declarado](#delete-admin-plans-app-plan)                                                     | `DELETE /admin/plans/{app}/{plan}`                                               | Usuario |
| [Lista los avisos enviados a los móviles](#get-admin-push)                                                          | `GET /admin/push`                                                                | Usuario |
| [Envía o programa un aviso a los móviles](#post-admin-push)                                                         | `POST /admin/push`                                                               | Usuario |
| [Cancela un aviso programado que no ha salido](#delete-admin-push-objectid)                                         | `DELETE /admin/push/{objectId}`                                                  | Usuario |
| [Lista las audiencias guardadas](#get-admin-push-audiences)                                                         | `GET /admin/push/audiences`                                                      | Usuario |
| [A cuántos móviles llegaría un aviso](#get-admin-push-reach)                                                        | `GET /admin/push/reach`                                                          | Usuario |
| [Lista los roles, sus permisos y sus usuarios](#get-admin-roles)                                                    | `GET /admin/roles`                                                               | Usuario |
| [Crea un rol personalizado](#post-admin-roles)                                                                      | `POST /admin/roles`                                                              | Usuario |
| [Cambia los permisos o la descripción de un rol](#put-admin-roles-role)                                             | `PUT /admin/roles/{role}`                                                        | Usuario |
| [Borra un rol personalizado](#delete-admin-roles-role)                                                              | `DELETE /admin/roles/{role}`                                                     | Usuario |
| [Quién tiene un rol, por páginas](#get-admin-roles-role-users)                                                      | `GET /admin/roles/{role}/users`                                                  | Usuario |
| [Da un rol a un usuario](#post-admin-roles-role-users)                                                              | `POST /admin/roles/{role}/users`                                                 | Usuario |
| [Quita un rol a un usuario](#delete-admin-roles-role-users-userid)                                                  | `DELETE /admin/roles/{role}/users/{userId}`                                      | Usuario |
| [Cómo está el servidor](#get-admin-system)                                                                          | `GET /admin/system`                                                              | Usuario |
| [Lista los trabajos en segundo plano](#get-admin-system-jobs)                                                       | `GET /admin/system/jobs`                                                         | Usuario |
| [Reintenta un trabajo que falló](#post-admin-system-jobs-jobid-retry)                                               | `POST /admin/system/jobs/{jobId}/retry`                                          | Usuario |
| [Lista las veces que se han ejecutado los trabajos programados](#get-admin-system-runs)                             | `GET /admin/system/runs`                                                         | Usuario |
| [Lista los trabajos programados](#get-admin-system-schedules)                                                       | `GET /admin/system/schedules`                                                    | Usuario |
| [Lanza ya un trabajo programado](#post-admin-system-schedules-objectid-run)                                         | `POST /admin/system/schedules/{objectId}/run`                                    | Usuario |
| [Qué ha respondido el servidor desde que arrancó](#get-admin-system-traffic)                                        | `GET /admin/system/traffic`                                                      | Usuario |
| [Lista los clientes](#get-admin-tenants)                                                                            | `GET /admin/tenants`                                                             | Usuario |
| [Crea un cliente](#post-admin-tenants)                                                                              | `POST /admin/tenants`                                                            | Usuario |
| [Lee un cliente](#get-admin-tenants-tenantid)                                                                       | `GET /admin/tenants/{tenantId}`                                                  | Usuario |
| [Cambia o suspende un cliente](#put-admin-tenants-tenantid)                                                         | `PUT /admin/tenants/{tenantId}`                                                  | Usuario |
| [Lee el servicio de IA de un cliente, sin su clave](#get-admin-tenants-tenantid-ai)                                 | `GET /admin/tenants/{tenantId}/ai`                                               | Usuario |
| [Guarda el servicio de IA de un cliente](#put-admin-tenants-tenantid-ai)                                            | `PUT /admin/tenants/{tenantId}/ai`                                               | Usuario |
| [Quita el servicio de IA de un cliente y su clave](#delete-admin-tenants-tenantid-ai)                               | `DELETE /admin/tenants/{tenantId}/ai`                                            | Usuario |
| [Lee el bucket propio de un cliente, sin su clave](#get-admin-tenants-tenantid-bucket)                              | `GET /admin/tenants/{tenantId}/bucket`                                           | Usuario |
| [Guarda el bucket propio de un cliente](#put-admin-tenants-tenantid-bucket)                                         | `PUT /admin/tenants/{tenantId}/bucket`                                           | Usuario |
| [Quita el bucket propio de un cliente y su clave](#delete-admin-tenants-tenantid-bucket)                            | `DELETE /admin/tenants/{tenantId}/bucket`                                        | Usuario |
| [Borra un cliente suspendido y todos sus datos](#post-admin-tenants-tenantid-erase)                                 | `POST /admin/tenants/{tenantId}/erase`                                           | Usuario |
| [Lista las invitaciones pendientes de un cliente](#get-admin-tenants-tenantid-invitations)                          | `GET /admin/tenants/{tenantId}/invitations`                                      | Usuario |
| [Invita a alguien a un cliente por su email](#post-admin-tenants-tenantid-invitations)                              | `POST /admin/tenants/{tenantId}/invitations`                                     | Usuario |
| [Revoca una invitación de un cliente](#delete-admin-tenants-tenantid-invitations-invitationid)                      | `DELETE /admin/tenants/{tenantId}/invitations/{invitationId}`                    | Usuario |
| [Lista los usuarios de un cliente](#get-admin-tenants-tenantid-members)                                             | `GET /admin/tenants/{tenantId}/members`                                          | Usuario |
| [Añade un usuario a un cliente](#post-admin-tenants-tenantid-members)                                               | `POST /admin/tenants/{tenantId}/members`                                         | Usuario |
| [Cambia el rol de un usuario en un cliente](#put-admin-tenants-tenantid-members-userid)                             | `PUT /admin/tenants/{tenantId}/members/{userId}`                                 | Usuario |
| [Quita un usuario de un cliente](#delete-admin-tenants-tenantid-members-userid)                                     | `DELETE /admin/tenants/{tenantId}/members/{userId}`                              | Usuario |
| [Consumo por cliente y micro-app](#get-admin-usage)                                                                 | `GET /admin/usage`                                                               | Usuario |
| [Consumo en CSV, para facturar](#get-admin-usage-csv)                                                               | `GET /admin/usage.csv`                                                           | Usuario |
| [Lista los usuarios, y con q los busca por su nombre o su email](#get-admin-users)                                  | `GET /admin/users`                                                               | Usuario |
| [Crea la cuenta de otra persona y le manda el enlace para su contraseña](#post-admin-users)                         | `POST /admin/users`                                                              | Usuario |
| [Lee un usuario](#get-admin-users-objectid)                                                                         | `GET /admin/users/{objectId}`                                                    | Usuario |
| [Borra una cuenta y lo que Zenith guarda de ella](#delete-admin-users-objectid)                                     | `DELETE /admin/users/{objectId}`                                                 | Usuario |
| [Si la cuenta está bloqueada, con qué se creó y si confirmó su correo](#get-admin-users-objectid-account)           | `GET /admin/users/{objectId}/account`                                            | Usuario |
| [Bloquea o desbloquea una cuenta](#put-admin-users-objectid-account)                                                | `PUT /admin/users/{objectId}/account`                                            | Usuario |
| [Manda otra vez el enlace para elegir la contraseña](#post-admin-users-objectid-invite)                             | `POST /admin/users/{objectId}/invite`                                            | Usuario |
| [Sesiones abiertas de un usuario](#get-admin-users-objectid-sessions)                                               | `GET /admin/users/{objectId}/sessions`                                           | Usuario |
| [Cierra una sesión de un usuario](#delete-admin-users-objectid-sessions-sid)                                        | `DELETE /admin/users/{objectId}/sessions/{sid}`                                  | Usuario |
| [Cierra todas las sesiones de un usuario](#post-admin-users-objectid-sessions-revoke)                               | `POST /admin/users/{objectId}/sessions/revoke`                                   | Usuario |
| [Los roles de una persona y lo que puede hacer con ellos](#get-admin-users-userid-roles)                            | `GET /admin/users/{userId}/roles`                                                | Usuario |
| [Lista los procesos](#get-admin-workflows)                                                                          | `GET /admin/workflows`                                                           | Usuario |
| [Lee un proceso](#get-admin-workflows-name)                                                                         | `GET /admin/workflows/{name}`                                                    | Usuario |
| [Enciende o apaga un proceso](#put-admin-workflows-name)                                                            | `PUT /admin/workflows/{name}`                                                    | Usuario |
| [Lanza un proceso a mano](#post-admin-workflows-name-run)                                                           | `POST /admin/workflows/{name}/run`                                               | Usuario |
| [Historial de un proceso](#get-admin-workflows-name-runs)                                                           | `GET /admin/workflows/{name}/runs`                                               | Usuario |
| [Reintenta una ejecución fallida](#post-admin-workflows-name-runs-runid-retry)                                      | `POST /admin/workflows/{name}/runs/{runId}/retry`                                | Usuario |
| [Lista los espacios de trabajo](#get-admin-workspaces)                                                              | `GET /admin/workspaces`                                                          | Usuario |
| [Las invitaciones pendientes de un espacio de trabajo](#get-admin-workspaces-workspaceid-invitations)               | `GET /admin/workspaces/{workspaceId}/invitations`                                | Usuario |
| [Lista los miembros de un espacio de trabajo](#get-admin-workspaces-workspaceid-members)                            | `GET /admin/workspaces/{workspaceId}/members`                                    | Usuario |
| [Añade a una persona a un espacio de trabajo](#post-admin-workspaces-workspaceid-members)                           | `POST /admin/workspaces/{workspaceId}/members`                                   | Usuario |
| [Anula una invitación pendiente](#delete-admin-workspaces-invitations-invitationid)                                 | `DELETE /admin/workspaces/invitations/{invitationId}`                            | Usuario |
| [Cambia el papel o el estado de un miembro](#put-admin-workspaces-members-memberid)                                 | `PUT /admin/workspaces/members/{memberId}`                                       | Usuario |
| [Quita a un miembro de su espacio de trabajo](#delete-admin-workspaces-members-memberid)                            | `DELETE /admin/workspaces/members/{memberId}`                                    | Usuario |
| [Busca a quién añadir, por su nombre o su email](#get-admin-workspaces-people)                                      | `GET /admin/workspaces/people`                                                   | Usuario |

## Lista los servicios de IA que puede tener un cliente {#get-admin-ai-services}

`GET /admin/ai/services`

**Acceso:** usuario con sesión.

Con el permiso tenants:read (RBAC); ejecuta GET /ai/tenants/services.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].id`, `results[].name`, `results[].models`, `results[].needsBaseURL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/ai/services" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las apps del catálogo con sus releases {#get-admin-apps}

`GET /admin/apps`

**Acceso:** usuario con sesión.

Con el permiso apps:read (RBAC). Ejecuta las funciones de la pieza apps con la sesión del que llama.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].appId`, `results[].name`, `results[].kind`, `results[].description`, `results[].repository`, `results[].channels`, `results[].active`, `results[].tags`, `results[].createdBy`, `results[].createdAt`, `results[].updatedAt`, `results[].releases`, `results[].releases[].releaseId`, `results[].releases[].appId`, `results[].releases[].version`, `results[].releases[].platform`, `results[].releases[].channel`, `results[].releases[].artifactUrl`, `results[].releases[].artifactKind`, `results[].releases[].sha256`, `results[].releases[].size`, `results[].releases[].signature`, `results[].releases[].signingKeyId`, `results[].releases[].notes`, `results[].releases[].status`, `results[].releases[].yanked`, `results[].releases[].rolloutPercent`, `results[].releases[].minVersion`, `results[].releases[].publishedAt`, `results[].releases[].publishedBy`, `results[].releases[].yankedBy`, `results[].releases[].createdBy`, `results[].releases[].createdAt`, `results[].releasesTotal`, `total`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/apps" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una app en el catálogo {#post-admin-apps}

`POST /admin/apps`

**Acceso:** usuario con sesión.

Con el permiso apps:publish (RBAC). Ejecuta las funciones de la pieza apps con la sesión del que llama.

**Cuerpo** (`application/json`)

| Nombre        | Tipo                   | Requerido | Descripción      |
| ------------- | ---------------------- | --------- | ---------------- |
| `appId`       | `string`               | Sí        |                  |
| `name`        | `string`               | Sí        |                  |
| `kind`        | `string`               | Sí        |                  |
| `description` | `string`               | No        |                  |
| `repository`  | `string`               | No        | Una URL https:// |
| `channels`    | `"stable" \| "beta"[]` | No        |                  |
| `tags`        | `string[]`             | No        |                  |

**Respuestas**

- `201`: creado. Campos: `app`, `app.objectId`, `app.appId`, `app.name`, `app.kind`, `app.description`, `app.repository`, `app.channels`, `app.active`, `app.tags`, `app.createdBy`, `app.createdAt`, `app.updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/apps" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"appId":"<appId>","name":"<name>","kind":"<kind>"}'
```

## Cambia una app del catálogo {#put-admin-apps}

`PUT /admin/apps`

**Acceso:** usuario con sesión.

Cambia una app del catálogo (appId en el cuerpo)

Con el permiso apps:publish (RBAC). Ejecuta las funciones de la pieza apps con la sesión del que llama.

**Cuerpo** (`application/json`)

| Nombre        | Tipo                   | Requerido | Descripción      |
| ------------- | ---------------------- | --------- | ---------------- |
| `appId`       | `string`               | Sí        |                  |
| `name`        | `string`               | No        |                  |
| `kind`        | `string`               | No        |                  |
| `description` | `string`               | No        |                  |
| `repository`  | `string`               | No        | Una URL https:// |
| `channels`    | `"stable" \| "beta"[]` | No        |                  |
| `tags`        | `string[]`             | No        |                  |
| `active`      | `boolean`              | No        |                  |

**Respuestas**

- `200`: correcto. Campos: `app`, `app.objectId`, `app.appId`, `app.name`, `app.kind`, `app.description`, `app.repository`, `app.channels`, `app.active`, `app.tags`, `app.createdBy`, `app.createdAt`, `app.updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/apps" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"appId":"<appId>"}'
```

## Crea una release {#post-admin-apps-releases}

`POST /admin/apps/releases`

**Acceso:** usuario con sesión.

Crea una release (borrador, o publicada con publish: true)

Con el permiso apps:publish (RBAC). Ejecuta las funciones de la pieza apps con la sesión del que llama.

**Cuerpo** (`application/json`)

| Nombre           | Tipo                 | Requerido | Descripción                   |
| ---------------- | -------------------- | --------- | ----------------------------- |
| `appId`          | `string`             | Sí        |                               |
| `version`        | `string`             | Sí        | 1.2.3                         |
| `platform`       | `string`             | Sí        | linux-x64, o any              |
| `channel`        | `"stable" \| "beta"` | No        |                               |
| `artifactUrl`    | `string`             | Sí        | https:// o una referencia OCI |
| `sha256`         | `string`             | Sí        |                               |
| `size`           | `integer`            | No        |                               |
| `signature`      | `string`             | No        |                               |
| `signingKeyId`   | `string`             | No        |                               |
| `publish`        | `boolean`            | No        |                               |
| `rolloutPercent` | `integer`            | No        |                               |
| `minVersion`     | `string`             | No        |                               |
| `notes`          | `string`             | No        |                               |

**Respuestas**

- `201`: creado. Campos: `success`, `release`, `release.releaseId`, `release.appId`, `release.version`, `release.platform`, `release.channel`, `release.artifactUrl`, `release.artifactKind`, `release.sha256`, `release.size`, `release.signature`, `release.signingKeyId`, `release.notes`, `release.status`, `release.yanked`, `release.rolloutPercent`, `release.minVersion`, `release.publishedAt`, `release.publishedBy`, `release.yankedBy`, `release.createdBy`, `release.createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/apps/releases" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"appId":"<appId>","version":"<version>","platform":"<platform>","artifactUrl":"<artifactUrl>","sha256":"<sha256>"}'
```

## Publica una release y cambia su despliegue, versión mínima o notas {#put-admin-apps-releases-releaseid}

`PUT /admin/apps/releases/{releaseId}`

**Acceso:** usuario con sesión.

Con el permiso apps:publish (RBAC). Ejecuta las funciones de la pieza apps con la sesión del que llama.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `releaseId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre           | Tipo      | Requerido |
| ---------------- | --------- | --------- |
| `rolloutPercent` | `integer` | No        |
| `minVersion`     | `string`  | No        |
| `notes`          | `string`  | No        |

**Respuestas**

- `200`: correcto. Campos: `release`, `release.releaseId`, `release.appId`, `release.version`, `release.platform`, `release.channel`, `release.artifactUrl`, `release.artifactKind`, `release.sha256`, `release.size`, `release.signature`, `release.signingKeyId`, `release.notes`, `release.status`, `release.yanked`, `release.rolloutPercent`, `release.minVersion`, `release.publishedAt`, `release.publishedBy`, `release.yankedBy`, `release.createdBy`, `release.createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/apps/releases/<releaseId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Retira una release {#delete-admin-apps-releases-releaseid}

`DELETE /admin/apps/releases/{releaseId}`

**Acceso:** usuario con sesión.

Retira una release (yank: no se borra)

Con el permiso apps:publish (RBAC). Ejecuta las funciones de la pieza apps con la sesión del que llama.

**Parámetros**

| Nombre      | En   | Tipo     | Requerido |
| ----------- | ---- | -------- | --------- |
| `releaseId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `release`, `release.releaseId`, `release.appId`, `release.version`, `release.platform`, `release.channel`, `release.artifactUrl`, `release.artifactKind`, `release.sha256`, `release.size`, `release.signature`, `release.signingKeyId`, `release.notes`, `release.status`, `release.yanked`, `release.rolloutPercent`, `release.minVersion`, `release.publishedAt`, `release.publishedBy`, `release.yankedBy`, `release.createdBy`, `release.createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/apps/releases/<releaseId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Qué ha hecho el equipo por /admin, con la comprobación de cada firma {#get-admin-audit}

`GET /admin/audit`

**Acceso:** usuario con sesión.

Con el permiso audit:read (RBAC). actor, resource, outcome (success, failure o denied), from, to, limit (100 como mucho), skip y count=1. check: valid, altered (alguien cambió la entrada, o AUDIT_SIGNING_KEY es otra) o unknown (sin AUDIT_SIGNING_KEY no se puede comprobar lo que firmó otro proceso). Con count=1, missing dice cuántas entradas se han borrado de todo el registro.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].actor`, `results[].action`, `results[].resource`, `results[].resourceId`, `results[].timestamp`, `results[].ipAddress`, `results[].metadata`, `results[].check`, `count`, `missing`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/audit" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las automatizaciones {#get-admin-automations}

`GET /admin/automations`

**Acceso:** usuario con sesión.

Con el permiso automation:read (RBAC). q, active (1 o 0), limit (100 como mucho) y skip. Solo se escriben desde aquí las que miran el CRM y crean una tarea o un aviso para alguien del equipo (editable). De las demás no se dice qué llevan sus pasos.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].description`, `results[].isActive`, `results[].editable`, `results[].conditions`, `results[].conditions[].field`, `results[].conditions[].op`, `results[].conditions[].value`, `results[].actions`, `results[].actions[].type`, `results[].actions[].title`, `results[].actions[].body`, `results[].actions[].assignTo`, `results[].actions[].userId`, `results[].actions[].priority`, `results[].actions[].dueInDays`, `results[].about`, `results[].when`, `results[].event`, `results[].steps`, `results[].runCount`, `results[].errorCount`, `results[].lastRunAt`, `results[].lastError`, `results[].createdAt`, `results[].updatedAt`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/automations" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una automatización del CRM {#post-admin-automations}

`POST /admin/automations`

**Acceso:** usuario con sesión.

Con el permiso automation:manage (RBAC). Pide también crm:read. Solo se escriben desde aquí las que miran el CRM y crean una tarea o un aviso para alguien del equipo (editable). De las demás no se dice qué llevan sus pasos.

**Cuerpo** (`application/json`)

| Nombre                | Tipo                                          | Requerido | Descripción                 |
| --------------------- | --------------------------------------------- | --------- | --------------------------- |
| `name`                | `string`                                      | Sí        |                             |
| `description`         | `string`                                      | No        |                             |
| `isActive`            | `boolean`                                     | No        |                             |
| `about`               | `"contact" \| "lead" \| "deal" \| "account"`  | Sí        |                             |
| `when`                | `"created" \| "updated"`                      | Sí        |                             |
| `conditions`          | `object[]`                                    | No        | Se tienen que cumplir todas |
| `conditions[].field`  | `string`                                      | Sí        |                             |
| `conditions[].op`     | `"eq" \| "neq" \| "gt" \| "lt" \| "contains"` | Sí        |                             |
| `conditions[].value`  |                                               | Sí        |                             |
| `actions`             | `object[]`                                    | Sí        |                             |
| `actions[].type`      | `"create_task" \| "send_notification"`        | Sí        |                             |
| `actions[].title`     | `string`                                      | No        |                             |
| `actions[].body`      | `string`                                      | No        |                             |
| `actions[].assignTo`  | `string`                                      | No        |                             |
| `actions[].userId`    | `string`                                      | No        |                             |
| `actions[].priority`  | `string`                                      | No        |                             |
| `actions[].dueInDays` | `integer`                                     | No        |                             |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `description`, `isActive`, `editable`, `conditions`, `conditions[].field`, `conditions[].op`, `conditions[].value`, `actions`, `actions[].type`, `actions[].title`, `actions[].body`, `actions[].assignTo`, `actions[].userId`, `actions[].priority`, `actions[].dueInDays`, `about`, `when`, `event`, `steps`, `runCount`, `errorCount`, `lastRunAt`, `lastError`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/automations" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","about":"contact","when":"created","actions":[]}'
```

## Lee una automatización {#get-admin-automations-objectid}

`GET /admin/automations/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso automation:read (RBAC). Solo se escriben desde aquí las que miran el CRM y crean una tarea o un aviso para alguien del equipo (editable). De las demás no se dice qué llevan sus pasos.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `description`, `isActive`, `editable`, `conditions`, `conditions[].field`, `conditions[].op`, `conditions[].value`, `actions`, `actions[].type`, `actions[].title`, `actions[].body`, `actions[].assignTo`, `actions[].userId`, `actions[].priority`, `actions[].dueInDays`, `about`, `when`, `event`, `steps`, `runCount`, `errorCount`, `lastRunAt`, `lastError`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/automations/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia una automatización, o la enciende y la apaga {#put-admin-automations-objectid}

`PUT /admin/automations/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso automation:manage (RBAC). De una que no es editable, solo isActive. Solo se escriben desde aquí las que miran el CRM y crean una tarea o un aviso para alguien del equipo (editable). De las demás no se dice qué llevan sus pasos.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre                | Tipo                                          | Requerido | Descripción                 |
| --------------------- | --------------------------------------------- | --------- | --------------------------- |
| `name`                | `string`                                      | No        |                             |
| `description`         | `string`                                      | No        |                             |
| `isActive`            | `boolean`                                     | No        |                             |
| `about`               | `"contact" \| "lead" \| "deal" \| "account"`  | No        |                             |
| `when`                | `"created" \| "updated"`                      | No        |                             |
| `conditions`          | `object[]`                                    | No        | Se tienen que cumplir todas |
| `conditions[].field`  | `string`                                      | Sí        |                             |
| `conditions[].op`     | `"eq" \| "neq" \| "gt" \| "lt" \| "contains"` | Sí        |                             |
| `conditions[].value`  |                                               | Sí        |                             |
| `actions`             | `object[]`                                    | No        |                             |
| `actions[].type`      | `"create_task" \| "send_notification"`        | Sí        |                             |
| `actions[].title`     | `string`                                      | No        |                             |
| `actions[].body`      | `string`                                      | No        |                             |
| `actions[].assignTo`  | `string`                                      | No        |                             |
| `actions[].userId`    | `string`                                      | No        |                             |
| `actions[].priority`  | `string`                                      | No        |                             |
| `actions[].dueInDays` | `integer`                                     | No        |                             |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `description`, `isActive`, `editable`, `conditions`, `conditions[].field`, `conditions[].op`, `conditions[].value`, `actions`, `actions[].type`, `actions[].title`, `actions[].body`, `actions[].assignTo`, `actions[].userId`, `actions[].priority`, `actions[].dueInDays`, `about`, `when`, `event`, `steps`, `runCount`, `errorCount`, `lastRunAt`, `lastError`, `createdAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/automations/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra una automatización editable {#delete-admin-automations-objectid}

`DELETE /admin/automations/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso automation:manage (RBAC). Su historial se queda.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/automations/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Historial de una automatización {#get-admin-automations-objectid-runs}

`GET /admin/automations/{objectId}/runs`

**Acceso:** usuario con sesión.

Con el permiso automation:read (RBAC). De la más nueva a la más antigua. Los errores salen sin credenciales.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].status`, `results[].actionsRun`, `results[].durationMs`, `results[].error`, `results[].attempts`, `results[].nextAttemptAt`, `results[].createdAt`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/automations/xWMyZ4YYGX/runs" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## A quién puede nombrar una automatización {#get-admin-automations-people}

`GET /admin/automations/people`

**Acceso:** usuario con sesión.

A quién puede nombrar una automatización: las personas del equipo que ven el CRM

Con el permiso automation:manage (RBAC). Solo su identificador y su nombre.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].username`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/automations/people" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Busca a quién suscribir, por su nombre o su email {#get-admin-billing-people}

`GET /admin/billing/people`

**Acceso:** usuario con sesión.

Con el permiso licenses:manage (RBAC). Los 20 primeros: solo su identificador, su nombre y su email.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].username`, `results[].email`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/billing/people" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los precios a los que se puede suscribir a alguien {#get-admin-billing-prices}

`GET /admin/billing/prices`

**Acceso:** usuario con sesión.

Con el permiso licenses:read (RBAC). Los recurrentes y activos de Stripe, 100 como mucho.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].id`, `results[].name`, `results[].amount`, `results[].currency`, `results[].interval`, `results[].intervalCount`, `results[].metered`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/billing/prices" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las suscripciones, con el nombre de cada persona {#get-admin-billing-subscriptions}

`GET /admin/billing/subscriptions`

**Acceso:** usuario con sesión.

Con el permiso licenses:read (RBAC). status, userId, limit, skip y count=1. configured: false si falta la clave de Stripe.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].subscriptionId`, `results[].userId`, `results[].status`, `results[].priceIds`, `results[].currentPeriodEnd`, `results[].cancelAtPeriodEnd`, `names`, `configured`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/billing/subscriptions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Suscribe a una persona a un precio {#post-admin-billing-subscriptions}

`POST /admin/billing/subscriptions`

**Acceso:** usuario con sesión.

Con el permiso licenses:manage (RBAC). La da de alta en Stripe la primera vez. 409 si ya tiene una suscripción a ese precio.

**Cuerpo** (`application/json`)

| Nombre      | Tipo      | Requerido | Descripción                           |
| ----------- | --------- | --------- | ------------------------------------- |
| `userId`    | `string`  | Sí        |                                       |
| `priceId`   | `string`  | Sí        |                                       |
| `trialDays` | `integer` | No        | Días de prueba antes del primer cobro |

**Respuestas**

- `201`: creado. Campos: `subscriptionId`, `status`, `currentPeriodEnd`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/billing/subscriptions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"userId":"<userId>","priceId":"<priceId>"}'
```

## Cancela una suscripción al acabar el periodo pagado {#post-admin-billing-subscriptions-subscriptionid-cancel}

`POST /admin/billing/subscriptions/{subscriptionId}/cancel`

**Acceso:** usuario con sesión.

Con el permiso licenses:manage (RBAC). No devuelve dinero: se cobra hasta el final del periodo en curso y no se renueva.

**Parámetros**

| Nombre           | En   | Tipo     | Requerido |
| ---------------- | ---- | -------- | --------- |
| `subscriptionId` | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `subscriptionId`, `status`, `currentPeriodEnd`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/billing/subscriptions/<subscriptionId>/cancel" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Las últimas facturas de quien tiene una suscripción {#get-admin-billing-subscriptions-subscriptionid-invoices}

`GET /admin/billing/subscriptions/{subscriptionId}/invoices`

**Acceso:** usuario con sesión.

Con el permiso licenses:read (RBAC). Las 24 últimas, tal como están en Stripe.

**Parámetros**

| Nombre           | En   | Tipo     | Requerido |
| ---------------- | ---- | -------- | --------- |
| `subscriptionId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].id`, `results[].status`, `results[].currency`, `results[].amountDue`, `results[].amountPaid`, `results[].amountRefunded`, `results[].created`, `results[].hostedInvoiceUrl`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/billing/subscriptions/<subscriptionId>/invoices" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Devuelve dinero de una factura pagada {#post-admin-billing-subscriptions-subscriptionid-invoices-invoiceid-refund}

`POST /admin/billing/subscriptions/{subscriptionId}/invoices/{invoiceId}/refund`

**Acceso:** usuario con sesión.

Con el permiso payments:refund (RBAC). A la tarjeta con la que se pagó, con una nota de crédito. No cancela la suscripción. 409 si refunded ya no es lo que dice la factura: así un segundo envío no devuelve dos veces.

**Parámetros**

| Nombre           | En   | Tipo     | Requerido |
| ---------------- | ---- | -------- | --------- |
| `subscriptionId` | ruta | `string` | Sí        |
| `invoiceId`      | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre     | Tipo      | Requerido | Descripción                                          |
| ---------- | --------- | --------- | ---------------------------------------------------- |
| `amount`   | `integer` | Sí        | En la unidad menor de la moneda                      |
| `refunded` | `integer` | Sí        | Lo devuelto hasta ahora, como lo dice amountRefunded |

**Respuestas**

- `200`: correcto. Campos: `invoiceId`, `refundId`, `amount`, `amountRefunded`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/billing/subscriptions/<subscriptionId>/invoices/<invoiceId>/refund" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"amount":0,"refunded":0}'
```

## Pasa una suscripción a otro precio {#post-admin-billing-subscriptions-subscriptionid-price}

`POST /admin/billing/subscriptions/{subscriptionId}/price`

**Acceso:** usuario con sesión.

Con el permiso licenses:manage (RBAC). La diferencia por los días que quedan se cobra al momento o, si el precio nuevo es menor, queda a favor para las siguientes facturas. Si la tarjeta falla, 402 y no cambia nada. 409 si ya paga ese precio o la suscripción terminó.

**Parámetros**

| Nombre           | En   | Tipo     | Requerido |
| ---------------- | ---- | -------- | --------- |
| `subscriptionId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre    | Tipo     | Requerido |
| --------- | -------- | --------- |
| `priceId` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `subscriptionId`, `status`, `currentPeriodEnd`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/billing/subscriptions/<subscriptionId>/price" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"priceId":"<priceId>"}'
```

## Lista las categorías del foro {#get-admin-community-categories}

`GET /admin/community/categories`

**Acceso:** usuario con sesión.

Con el permiso community:read (RBAC). superadmin nunca.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].description`, `results[].position`, `results[].isPrivate`, `results[].postCount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/community/categories" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una categoría del foro {#post-admin-community-categories}

`POST /admin/community/categories`

**Acceso:** usuario con sesión.

Con el permiso community:manage (RBAC). superadmin nunca.

**Cuerpo** (`application/json`)

| Nombre        | Tipo      | Requerido |
| ------------- | --------- | --------- |
| `name`        | `string`  | Sí        |
| `description` | `string`  | No        |
| `position`    | `number`  | No        |
| `isPrivate`   | `boolean` | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `description`, `position`, `isPrivate`, `postCount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/community/categories" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

## Cambia una categoría del foro {#put-admin-community-categories-objectid}

`PUT /admin/community/categories/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso community:manage (RBAC). Hacerla privada la esconde a quien no es miembro.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre        | Tipo      | Requerido |
| ------------- | --------- | --------- |
| `name`        | `string`  | No        |
| `description` | `string`  | No        |
| `position`    | `number`  | No        |
| `isPrivate`   | `boolean` | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `description`, `position`, `isPrivate`, `postCount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/community/categories/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Busca a quién dar acceso, por su nombre o su email {#get-admin-community-people}

`GET /admin/community/people`

**Acceso:** usuario con sesión.

Con el permiso community:manage (RBAC). Los 20 primeros: solo su identificador, su nombre y su email.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].username`, `results[].email`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/community/people" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los artículos del blog, de cualquier autor {#get-admin-community-posts}

`GET /admin/community/posts`

**Acceso:** usuario con sesión.

Con el permiso community:read (RBAC). q, status, limit y skip. También los borradores.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].title`, `results[].slug`, `results[].status`, `results[].isPremium`, `results[].author`, `results[].excerpt`, `results[].viewCount`, `results[].voteCount`, `results[].publishedAt`, `results[].createdAt`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/community/posts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee un artículo del blog, con su texto {#get-admin-community-posts-objectid}

`GET /admin/community/posts/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso community:read (RBAC). superadmin nunca.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `slug`, `status`, `isPremium`, `author`, `excerpt`, `viewCount`, `voteCount`, `publishedAt`, `createdAt`, `text`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/community/posts/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Publica, retira o hace de pago un artículo {#put-admin-community-posts-objectid}

`PUT /admin/community/posts/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso community:manage (RBAC). status e isPremium: el texto es de su autor.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre      | Tipo                                   | Requerido |
| ----------- | -------------------------------------- | --------- |
| `status`    | `"draft" \| "published" \| "archived"` | No        |
| `isPremium` | `boolean`                              | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `slug`, `status`, `isPremium`, `author`, `excerpt`, `viewCount`, `voteCount`, `publishedAt`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/community/posts/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra un artículo del blog {#delete-admin-community-posts-objectid}

`DELETE /admin/community/posts/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso community:manage (RBAC). superadmin nunca.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/community/posts/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## A quién se ha dado acceso al contenido de pago {#get-admin-community-premium}

`GET /admin/community/premium`

**Acceso:** usuario con sesión.

Con el permiso community:read (RBAC). Quien paga una suscripción no sale: tiene acceso por ella.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].userId`, `results[].user`, `results[].note`, `results[].expiresAt`, `results[].createdAt`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/community/premium" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Da a una persona acceso al contenido de pago {#put-admin-community-premium-userid}

`PUT /admin/community/premium/{userId}`

**Acceso:** usuario con sesión.

Con el permiso community:manage (RBAC). expiresAt, si acaba algún día. Una por persona: la nueva sustituye a la anterior.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido | Descripción            |
| -------- | ---- | -------- | --------- | ---------------------- |
| `userId` | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre      | Tipo                         | Requerido |
| ----------- | ---------------------------- | --------- |
| `expiresAt` | `string \| null (date-time)` | No        |
| `note`      | `string`                     | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `userId`, `user`, `note`, `expiresAt`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/community/premium/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Quita a una persona el acceso que se le dio {#delete-admin-community-premium-userid}

`DELETE /admin/community/premium/{userId}`

**Acceso:** usuario con sesión.

Con el permiso community:manage (RBAC). Una suscripción en vigor le sigue dando acceso.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido | Descripción            |
| -------- | ---- | -------- | --------- | ---------------------- |
| `userId` | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/community/premium/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Borra una respuesta {#delete-admin-community-replies-objectid}

`DELETE /admin/community/replies/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso community:manage (RBAC). superadmin nunca.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/community/replies/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los hilos del foro, los de categorías privadas también {#get-admin-community-threads}

`GET /admin/community/threads`

**Acceso:** usuario con sesión.

Con el permiso community:read (RBAC). q, category, state (open, closed, solved o pinned), limit y skip.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].title`, `results[].closed`, `results[].solved`, `results[].isPinned`, `results[].isPremium`, `results[].author`, `results[].category`, `results[].replyCount`, `results[].viewCount`, `results[].lastReplyAt`, `results[].createdAt`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/community/threads" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee un hilo, sin sus respuestas {#get-admin-community-threads-objectid}

`GET /admin/community/threads/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso community:read (RBAC). superadmin nunca.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `closed`, `solved`, `isPinned`, `isPremium`, `author`, `category`, `replyCount`, `viewCount`, `lastReplyAt`, `createdAt`, `text`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/community/threads/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cierra, abre, fija o hace de pago un hilo {#put-admin-community-threads-objectid}

`PUT /admin/community/threads/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso community:manage (RBAC). superadmin nunca.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre      | Tipo      | Requerido |
| ----------- | --------- | --------- |
| `closed`    | `boolean` | No        |
| `isPinned`  | `boolean` | No        |
| `isPremium` | `boolean` | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `closed`, `solved`, `isPinned`, `isPremium`, `author`, `category`, `replyCount`, `viewCount`, `lastReplyAt`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/community/threads/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra un hilo con sus respuestas {#delete-admin-community-threads-objectid}

`DELETE /admin/community/threads/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso community:manage (RBAC). superadmin nunca.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/community/threads/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Las respuestas de un hilo, por páginas {#get-admin-community-threads-objectid-replies}

`GET /admin/community/threads/{objectId}/replies`

**Acceso:** usuario con sesión.

Con el permiso community:read (RBAC). De la más antigua a la más nueva.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].text`, `results[].author`, `results[].isAccepted`, `results[].voteCount`, `results[].createdAt`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/community/threads/xWMyZ4YYGX/replies" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las empresas {#get-admin-crm-accounts}

`GET /admin/crm/accounts`

**Acceso:** usuario con sesión.

Con el permiso crm:read (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].industry`, `results[].size`, `results[].revenue`, `results[].website`, `results[].email`, `results[].phone`, `results[].address`, `results[].taxId`, `results[].notes`, `results[].contacts`, `results[].owner`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/crm/accounts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una empresa {#post-admin-crm-accounts}

`POST /admin/crm/accounts`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Cuerpo** (`application/json`)

| Nombre     | Tipo              | Requerido |
| ---------- | ----------------- | --------- |
| `name`     | `string`          | Sí        |
| `industry` | `string \| null`  | No        |
| `size`     | `integer \| null` | No        |
| `revenue`  | `number \| null`  | No        |
| `website`  | `string \| null`  | No        |
| `email`    | `string \| null`  | No        |
| `phone`    | `string \| null`  | No        |
| `address`  | `string \| null`  | No        |
| `taxId`    | `string \| null`  | No        |
| `notes`    | `string \| null`  | No        |
| `ownerId`  | `string`          | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `industry`, `size`, `revenue`, `website`, `email`, `phone`, `address`, `taxId`, `notes`, `contacts`, `owner`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/crm/accounts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

## Lee una empresa {#get-admin-crm-accounts-objectid}

`GET /admin/crm/accounts/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:read (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `industry`, `size`, `revenue`, `website`, `email`, `phone`, `address`, `taxId`, `notes`, `contacts`, `owner`, `createdAt`, `updatedAt`, `ACL`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/crm/accounts/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia una empresa {#put-admin-crm-accounts-objectid}

`PUT /admin/crm/accounts/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre     | Tipo              | Requerido |
| ---------- | ----------------- | --------- |
| `name`     | `string`          | No        |
| `industry` | `string \| null`  | No        |
| `size`     | `integer \| null` | No        |
| `revenue`  | `number \| null`  | No        |
| `website`  | `string \| null`  | No        |
| `email`    | `string \| null`  | No        |
| `phone`    | `string \| null`  | No        |
| `address`  | `string \| null`  | No        |
| `taxId`    | `string \| null`  | No        |
| `notes`    | `string \| null`  | No        |
| `ownerId`  | `string`          | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `industry`, `size`, `revenue`, `website`, `email`, `phone`, `address`, `taxId`, `notes`, `contacts`, `owner`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/crm/accounts/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra una empresa {#delete-admin-crm-accounts-objectid}

`DELETE /admin/crm/accounts/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/crm/accounts/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las actividades {#get-admin-crm-activities}

`GET /admin/crm/activities`

**Acceso:** usuario con sesión.

Con el permiso crm:read (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].type`, `results[].subject`, `results[].contact`, `results[].lead`, `results[].deal`, `results[].account`, `results[].owner`, `results[].date`, `results[].dueAt`, `results[].completedAt`, `results[].notes`, `results[].outcome`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/crm/activities" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una actividad {#post-admin-crm-activities}

`POST /admin/crm/activities`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Cuerpo** (`application/json`)

| Nombre        | Tipo                                                 | Requerido |
| ------------- | ---------------------------------------------------- | --------- |
| `type`        | `"call" \| "email" \| "meeting" \| "task" \| "note"` | Sí        |
| `subject`     | `string`                                             | Sí        |
| `notes`       | `string`                                             | No        |
| `date`        | `string \| null (date-time)`                         | No        |
| `dueAt`       | `string \| null (date-time)`                         | No        |
| `completedAt` | `string \| null (date-time)`                         | No        |
| `outcome`     | `string \| null`                                     | No        |
| `contactId`   | `string \| null`                                     | No        |
| `leadId`      | `string \| null`                                     | No        |
| `dealId`      | `string \| null`                                     | No        |
| `accountId`   | `string \| null`                                     | No        |
| `ownerId`     | `string`                                             | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `type`, `subject`, `contact`, `lead`, `deal`, `account`, `owner`, `date`, `dueAt`, `completedAt`, `notes`, `outcome`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/crm/activities" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"type":"call","subject":"<subject>"}'
```

## Lee una actividad {#get-admin-crm-activities-objectid}

`GET /admin/crm/activities/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:read (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `subject`, `contact`, `lead`, `deal`, `account`, `owner`, `date`, `dueAt`, `completedAt`, `notes`, `outcome`, `createdAt`, `updatedAt`, `ACL`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/crm/activities/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia una actividad {#put-admin-crm-activities-objectid}

`PUT /admin/crm/activities/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre        | Tipo                                                 | Requerido |
| ------------- | ---------------------------------------------------- | --------- |
| `type`        | `"call" \| "email" \| "meeting" \| "task" \| "note"` | No        |
| `subject`     | `string`                                             | No        |
| `notes`       | `string`                                             | No        |
| `date`        | `string \| null (date-time)`                         | No        |
| `dueAt`       | `string \| null (date-time)`                         | No        |
| `completedAt` | `string \| null (date-time)`                         | No        |
| `outcome`     | `string \| null`                                     | No        |
| `contactId`   | `string \| null`                                     | No        |
| `leadId`      | `string \| null`                                     | No        |
| `dealId`      | `string \| null`                                     | No        |
| `accountId`   | `string \| null`                                     | No        |
| `ownerId`     | `string`                                             | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `subject`, `contact`, `lead`, `deal`, `account`, `owner`, `date`, `dueAt`, `completedAt`, `notes`, `outcome`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/crm/activities/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra una actividad {#delete-admin-crm-activities-objectid}

`DELETE /admin/crm/activities/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/crm/activities/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los contactos {#get-admin-crm-contacts}

`GET /admin/crm/contacts`

**Acceso:** usuario con sesión.

Con el permiso crm:read (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].email`, `results[].phone`, `results[].company`, `results[].account`, `results[].title`, `results[].tags`, `results[].source`, `results[].score`, `results[].notes`, `results[].owner`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/crm/contacts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un contacto {#post-admin-crm-contacts}

`POST /admin/crm/contacts`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Cuerpo** (`application/json`)

| Nombre      | Tipo                                                        | Requerido |
| ----------- | ----------------------------------------------------------- | --------- |
| `name`      | `string`                                                    | Sí        |
| `email`     | `string`                                                    | Sí        |
| `phone`     | `string \| null`                                            | No        |
| `company`   | `string \| null`                                            | No        |
| `accountId` | `string \| null`                                            | No        |
| `title`     | `string \| null`                                            | No        |
| `tags`      | `string[]`                                                  | No        |
| `source`    | `"manual" \| "web" \| "import" \| "referral" \| "campaign"` | No        |
| `notes`     | `string \| null`                                            | No        |
| `ownerId`   | `string`                                                    | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `email`, `phone`, `company`, `account`, `title`, `tags`, `source`, `score`, `notes`, `owner`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/crm/contacts" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","email":"<email>"}'
```

## Lee un contacto {#get-admin-crm-contacts-objectid}

`GET /admin/crm/contacts/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:read (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `email`, `phone`, `company`, `account`, `title`, `tags`, `source`, `score`, `notes`, `owner`, `createdAt`, `updatedAt`, `ACL`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/crm/contacts/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia un contacto {#put-admin-crm-contacts-objectid}

`PUT /admin/crm/contacts/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre      | Tipo                                                        | Requerido |
| ----------- | ----------------------------------------------------------- | --------- |
| `name`      | `string`                                                    | No        |
| `email`     | `string`                                                    | No        |
| `phone`     | `string \| null`                                            | No        |
| `company`   | `string \| null`                                            | No        |
| `accountId` | `string \| null`                                            | No        |
| `title`     | `string \| null`                                            | No        |
| `tags`      | `string[]`                                                  | No        |
| `source`    | `"manual" \| "web" \| "import" \| "referral" \| "campaign"` | No        |
| `notes`     | `string \| null`                                            | No        |
| `ownerId`   | `string`                                                    | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `email`, `phone`, `company`, `account`, `title`, `tags`, `source`, `score`, `notes`, `owner`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/crm/contacts/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra un contacto {#delete-admin-crm-contacts-objectid}

`DELETE /admin/crm/contacts/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/crm/contacts/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las oportunidades {#get-admin-crm-deals}

`GET /admin/crm/deals`

**Acceso:** usuario con sesión.

Con el permiso crm:read (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].title`, `results[].contacts`, `results[].contact`, `results[].account`, `results[].owner`, `results[].pipeline`, `results[].stage`, `results[].amount`, `results[].currency`, `results[].closeDate`, `results[].wonAt`, `results[].lostAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/crm/deals" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una oportunidad {#post-admin-crm-deals}

`POST /admin/crm/deals`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Cuerpo** (`application/json`)

| Nombre      | Tipo                         | Requerido |
| ----------- | ---------------------------- | --------- |
| `title`     | `string`                     | Sí        |
| `stage`     | `string`                     | Sí        |
| `pipeline`  | `string`                     | No        |
| `amount`    | `number \| null`             | No        |
| `currency`  | `string`                     | No        |
| `closeDate` | `string \| null (date-time)` | No        |
| `contactId` | `string \| null`             | No        |
| `accountId` | `string \| null`             | No        |
| `ownerId`   | `string`                     | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `title`, `contacts`, `contact`, `account`, `owner`, `pipeline`, `stage`, `amount`, `currency`, `closeDate`, `wonAt`, `lostAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/crm/deals" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"<title>","stage":"<stage>"}'
```

## Lee una oportunidad {#get-admin-crm-deals-objectid}

`GET /admin/crm/deals/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:read (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `contacts`, `contact`, `account`, `owner`, `pipeline`, `stage`, `amount`, `currency`, `closeDate`, `wonAt`, `lostAt`, `createdAt`, `updatedAt`, `ACL`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/crm/deals/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia una oportunidad {#put-admin-crm-deals-objectid}

`PUT /admin/crm/deals/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre      | Tipo                         | Requerido |
| ----------- | ---------------------------- | --------- |
| `title`     | `string`                     | No        |
| `stage`     | `string`                     | No        |
| `pipeline`  | `string`                     | No        |
| `amount`    | `number \| null`             | No        |
| `currency`  | `string`                     | No        |
| `closeDate` | `string \| null (date-time)` | No        |
| `contactId` | `string \| null`             | No        |
| `accountId` | `string \| null`             | No        |
| `ownerId`   | `string`                     | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `title`, `contacts`, `contact`, `account`, `owner`, `pipeline`, `stage`, `amount`, `currency`, `closeDate`, `wonAt`, `lostAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/crm/deals/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra una oportunidad {#delete-admin-crm-deals-objectid}

`DELETE /admin/crm/deals/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/crm/deals/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los leads {#get-admin-crm-leads}

`GET /admin/crm/leads`

**Acceso:** usuario con sesión.

Con el permiso crm:read (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].contact`, `results[].owner`, `results[].stage`, `results[].value`, `results[].currency`, `results[].probability`, `results[].closeDate`, `results[].lostReason`, `results[].score`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/crm/leads" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un lead {#post-admin-crm-leads}

`POST /admin/crm/leads`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Cuerpo** (`application/json`)

| Nombre        | Tipo                                                                                    | Requerido |
| ------------- | --------------------------------------------------------------------------------------- | --------- |
| `contactId`   | `string`                                                                                | Sí        |
| `stage`       | `"new" \| "contacted" \| "qualified" \| "proposal" \| "negotiation" \| "won" \| "lost"` | No        |
| `value`       | `number \| null`                                                                        | No        |
| `currency`    | `string`                                                                                | No        |
| `probability` | `number`                                                                                | No        |
| `closeDate`   | `string \| null (date-time)`                                                            | No        |
| `lostReason`  | `string \| null`                                                                        | No        |
| `ownerId`     | `string`                                                                                | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `contact`, `owner`, `stage`, `value`, `currency`, `probability`, `closeDate`, `lostReason`, `score`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/crm/leads" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"contactId":"<contactId>"}'
```

## Lee un lead {#get-admin-crm-leads-objectid}

`GET /admin/crm/leads/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:read (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `contact`, `owner`, `stage`, `value`, `currency`, `probability`, `closeDate`, `lostReason`, `score`, `createdAt`, `updatedAt`, `ACL`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/crm/leads/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia un lead {#put-admin-crm-leads-objectid}

`PUT /admin/crm/leads/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre        | Tipo                                                                                    | Requerido |
| ------------- | --------------------------------------------------------------------------------------- | --------- |
| `contactId`   | `string`                                                                                | No        |
| `stage`       | `"new" \| "contacted" \| "qualified" \| "proposal" \| "negotiation" \| "won" \| "lost"` | No        |
| `value`       | `number \| null`                                                                        | No        |
| `currency`    | `string`                                                                                | No        |
| `probability` | `number`                                                                                | No        |
| `closeDate`   | `string \| null (date-time)`                                                            | No        |
| `lostReason`  | `string \| null`                                                                        | No        |
| `ownerId`     | `string`                                                                                | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `contact`, `owner`, `stage`, `value`, `currency`, `probability`, `closeDate`, `lostReason`, `score`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/crm/leads/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra un lead {#delete-admin-crm-leads-objectid}

`DELETE /admin/crm/leads/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/crm/leads/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Convierte un lead en oportunidad {#post-admin-crm-leads-objectid-convert}

`POST /admin/crm/leads/{objectId}/convert`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre      | Tipo                 | Requerido |
| ----------- | -------------------- | --------- |
| `dealTitle` | `string`             | No        |
| `pipeline`  | `string`             | No        |
| `stage`     | `string`             | No        |
| `amount`    | `number`             | No        |
| `closeDate` | `string (date-time)` | No        |

**Respuestas**

- `201`: creado. Campos: `deal`, `deal.objectId`, `deal.title`, `deal.contacts`, `deal.contact`, `deal.account`, `deal.owner`, `deal.pipeline`, `deal.stage`, `deal.amount`, `deal.currency`, `deal.closeDate`, `deal.wonAt`, `deal.lostAt`, `deal.createdAt`, `deal.updatedAt`, `deal.ACL`, `leadId`, `converted`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/crm/leads/xWMyZ4YYGX/convert" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Puntúa un lead {#post-admin-crm-leads-objectid-qualify}

`POST /admin/crm/leads/{objectId}/qualify`

**Acceso:** usuario con sesión.

Con el permiso crm:manage (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `leadId`, `score`, `breakdown`, `breakdown.activityScore`, `breakdown.valueScore`, `breakdown.stageScore`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/crm/leads/xWMyZ4YYGX/qualify" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Quién puede llevar un registro del CRM {#get-admin-crm-people}

`GET /admin/crm/people`

**Acceso:** usuario con sesión.

Quién puede llevar un registro del CRM: las personas del equipo

Con el permiso crm:manage (RBAC). Solo el identificador y el nombre de usuario de quien tiene un rol con crm:read.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].username`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/crm/people" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Oportunidades por etapa, con un total por moneda {#get-admin-crm-pipeline-summary}

`GET /admin/crm/pipeline/summary`

**Acceso:** usuario con sesión.

Con el permiso crm:read (RBAC). Los registros de todos los dueños; ejecuta la pieza crm.

**Respuestas**

- `200`: correcto. Campos: `stages`, `stages[].stage`, `stages[].count`, `stages[].totalAmount`, `stages[].totals`, `stages[].totals[].currency`, `stages[].totals[].amount`, `totalDeals`, `grandTotal`, `totals`, `totals[].currency`, `totals[].amount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/crm/pipeline/summary" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los equipos de todos los usuarios, por cliente, usuario o app {#get-admin-devices}

`GET /admin/devices`

**Acceso:** usuario con sesión.

Con el permiso devices:read (RBAC). Ejecuta la pieza devices sobre los equipos de todos los usuarios.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].deviceId`, `results[].name`, `results[].platform`, `results[].arch`, `results[].osVersion`, `results[].hostname`, `results[].agent`, `results[].surface`, `results[].apps`, `results[].apps[].appId`, `results[].apps[].version`, `results[].apps[].channel`, `results[].status`, `results[].statusMessage`, `results[].online`, `results[].lastSeenAt`, `results[].revoked`, `results[].createdAt`, `results[].owner`, `results[].owner.userId`, `results[].owner.username`, `results[].owner.email`, `results[].installedVersion`, `results[].channel`, `total`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/devices" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Manda a un equipo una orden de actualización de una app {#post-admin-devices-deviceobjectid-update}

`POST /admin/devices/{deviceObjectId}/update`

**Acceso:** usuario con sesión.

Con el permiso devices:manage (RBAC). Ejecuta la pieza devices sobre los equipos de todos los usuarios.

**Parámetros**

| Nombre           | En   | Tipo     | Requerido |
| ---------------- | ---- | -------- | --------- |
| `deviceObjectId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre      | Tipo                 | Requerido |
| ----------- | -------------------- | --------- |
| `appId`     | `string`             | Sí        |
| `channel`   | `"stable" \| "beta"` | No        |
| `version`   | `string`             | No        |
| `releaseId` | `string`             | No        |

**Respuestas**

- `201`: creado. Campos: `batchId`, `targeted`, `superseded`, `commands`, `commands[].objectId`, `commands[].batchId`, `commands[].deviceObjectId`, `commands[].deviceName`, `commands[].appId`, `commands[].channel`, `commands[].status`, `commands[].progress`, `commands[].message`, `commands[].error`, `commands[].note`, `commands[].targetVersion`, `commands[].installedVersion`, `commands[].deliveredRelease`, `commands[].attempts`, `commands[].createdAt`, `commands[].deliveredAt`, `commands[].finishedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/devices/<deviceObjectId>/update" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"appId":"<appId>"}'
```

## Lista los empleados {#get-admin-erp-employees}

`GET /admin/erp/employees`

**Acceso:** usuario con sesión.

Con el permiso employees:read (RBAC). Un patrón como \*:read o \*:manage no da este permiso.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].email`, `results[].role`, `results[].department`, `results[].salary`, `results[].currency`, `results[].startDate`, `results[].status`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/employees" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un empleado {#post-admin-erp-employees}

`POST /admin/erp/employees`

**Acceso:** usuario con sesión.

Con el permiso employees:manage (RBAC). Un patrón como \*:read o \*:manage no da este permiso.

**Cuerpo** (`application/json`)

| Nombre       | Tipo                 | Requerido |
| ------------ | -------------------- | --------- |
| `name`       | `string`             | Sí        |
| `email`      | `string`             | Sí        |
| `role`       | `string`             | Sí        |
| `department` | `string`             | Sí        |
| `salary`     | `number`             | Sí        |
| `currency`   | `string`             | No        |
| `startDate`  | `string (date-time)` | Sí        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `email`, `role`, `department`, `salary`, `currency`, `startDate`, `status`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/erp/employees" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>","email":"<email>","role":"<role>","department":"<department>","salary":0,"startDate":"<startDate>"}'
```

## Lee un empleado {#get-admin-erp-employees-objectid}

`GET /admin/erp/employees/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso employees:read (RBAC). Un patrón como \*:read o \*:manage no da este permiso.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `email`, `role`, `department`, `salary`, `currency`, `startDate`, `status`, `createdAt`, `updatedAt`, `ACL`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/employees/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia un empleado {#put-admin-erp-employees-objectid}

`PUT /admin/erp/employees/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso employees:manage (RBAC). Un patrón como \*:read o \*:manage no da este permiso.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre       | Tipo                                     | Requerido |
| ------------ | ---------------------------------------- | --------- |
| `name`       | `string`                                 | No        |
| `email`      | `string`                                 | No        |
| `role`       | `string`                                 | No        |
| `department` | `string`                                 | No        |
| `salary`     | `number`                                 | No        |
| `currency`   | `string`                                 | No        |
| `startDate`  | `string (date-time)`                     | No        |
| `status`     | `"active" \| "inactive" \| "terminated"` | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `email`, `role`, `department`, `salary`, `currency`, `startDate`, `status`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/erp/employees/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Lista las facturas {#get-admin-erp-invoices}

`GET /admin/erp/invoices`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].number`, `results[].series`, `results[].seq`, `results[].customer`, `results[].account`, `results[].order`, `results[].currency`, `results[].notes`, `results[].lines`, `results[].subtotal`, `results[].tax`, `results[].total`, `results[].status`, `results[].dueDate`, `results[].paidAt`, `results[].paidAmount`, `results[].refundedAmount`, `results[].waivedAmount`, `results[].lastPayment`, `results[].pendingAmount`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/invoices" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una factura {#post-admin-erp-invoices}

`POST /admin/erp/invoices`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Cuerpo** (`application/json`)

| Nombre                | Tipo                         | Requerido |
| --------------------- | ---------------------------- | --------- |
| `customerId`          | `string \| null`             | No        |
| `accountId`           | `string \| null`             | No        |
| `orderId`             | `string \| null`             | No        |
| `currency`            | `string`                     | No        |
| `notes`               | `string \| null`             | No        |
| `dueDate`             | `string \| null (date-time)` | No        |
| `lines`               | `object[]`                   | Sí        |
| `lines[].description` | `string`                     | Sí        |
| `lines[].qty`         | `number`                     | Sí        |
| `lines[].price`       | `number`                     | Sí        |
| `lines[].tax`         | `number`                     | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `number`, `series`, `seq`, `customer`, `account`, `order`, `currency`, `notes`, `lines`, `subtotal`, `tax`, `total`, `status`, `dueDate`, `paidAt`, `paidAmount`, `refundedAmount`, `waivedAmount`, `lastPayment`, `pendingAmount`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/erp/invoices" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"lines":[]}'
```

## Lee una factura {#get-admin-erp-invoices-objectid}

`GET /admin/erp/invoices/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `number`, `series`, `seq`, `customer`, `account`, `order`, `currency`, `notes`, `lines`, `subtotal`, `tax`, `total`, `status`, `dueDate`, `paidAt`, `paidAmount`, `refundedAmount`, `waivedAmount`, `lastPayment`, `pendingAmount`, `createdAt`, `updatedAt`, `ACL`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/invoices/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia una factura {#put-admin-erp-invoices-objectid}

`PUT /admin/erp/invoices/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre                | Tipo                         | Requerido |
| --------------------- | ---------------------------- | --------- |
| `customerId`          | `string \| null`             | No        |
| `accountId`           | `string \| null`             | No        |
| `orderId`             | `string \| null`             | No        |
| `currency`            | `string`                     | No        |
| `notes`               | `string \| null`             | No        |
| `dueDate`             | `string \| null (date-time)` | No        |
| `lines`               | `object[]`                   | No        |
| `lines[].description` | `string`                     | Sí        |
| `lines[].qty`         | `number`                     | Sí        |
| `lines[].price`       | `number`                     | Sí        |
| `lines[].tax`         | `number`                     | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `number`, `series`, `seq`, `customer`, `account`, `order`, `currency`, `notes`, `lines`, `subtotal`, `tax`, `total`, `status`, `dueDate`, `paidAt`, `paidAmount`, `refundedAmount`, `waivedAmount`, `lastPayment`, `pendingAmount`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/erp/invoices/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Registra un cobro de una factura {#post-admin-erp-invoices-objectid-payment}

`POST /admin/erp/invoices/{objectId}/payment`

**Acceso:** usuario con sesión.

Registra un cobro de una factura: lo que se diga, o todo lo pendiente

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre          | Tipo                                              | Requerido |
| --------------- | ------------------------------------------------- | --------- |
| `method`        | `"bank_transfer" \| "card" \| "cash" \| "crypto"` | Sí        |
| `amount`        | `number`                                          | No        |
| `transactionId` | `string \| null`                                  | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `number`, `series`, `seq`, `customer`, `account`, `order`, `currency`, `notes`, `lines`, `subtotal`, `tax`, `total`, `status`, `dueDate`, `paidAt`, `paidAmount`, `refundedAmount`, `waivedAmount`, `lastPayment`, `createdAt`, `updatedAt`, `ACL`, `pendingAmount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/erp/invoices/xWMyZ4YYGX/payment" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"method":"bank_transfer"}'
```

## Lista los cobros y devoluciones de una factura {#get-admin-erp-invoices-objectid-payments}

`GET /admin/erp/invoices/{objectId}/payments`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].type`, `results[].amount`, `results[].currency`, `results[].method`, `results[].invoice`, `results[].status`, `results[].transactionId`, `results[].reason`, `results[].processedAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/invoices/xWMyZ4YYGX/payments" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Registra una devolución, hasta lo cobrado {#post-admin-erp-invoices-objectid-refund}

`POST /admin/erp/invoices/{objectId}/refund`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre          | Tipo                                              | Requerido |
| --------------- | ------------------------------------------------- | --------- |
| `method`        | `"bank_transfer" \| "card" \| "cash" \| "crypto"` | Sí        |
| `amount`        | `number`                                          | Sí        |
| `reason`        | `string`                                          | Sí        |
| `stillOwed`     | `boolean`                                         | No        |
| `transactionId` | `string \| null`                                  | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `number`, `series`, `seq`, `customer`, `account`, `order`, `currency`, `notes`, `lines`, `subtotal`, `tax`, `total`, `status`, `dueDate`, `paidAt`, `paidAmount`, `refundedAmount`, `waivedAmount`, `lastPayment`, `createdAt`, `updatedAt`, `ACL`, `pendingAmount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/erp/invoices/xWMyZ4YYGX/refund" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"amount":0,"method":"bank_transfer","reason":"<reason>"}'
```

## Marca una factura como enviada {#post-admin-erp-invoices-objectid-status}

`POST /admin/erp/invoices/{objectId}/status`

**Acceso:** usuario con sesión.

Marca una factura como enviada (toma su número), vencida o cancelada

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre     | Tipo                                 | Requerido | Descripción                                                     |
| ---------- | ------------------------------------ | --------- | --------------------------------------------------------------- |
| `status`   | `"sent" \| "cancelled" \| "overdue"` | Sí        |                                                                 |
| `seriesId` | `string`                             | No        | La serie de su número al enviarla; sin ella, la que está en uso |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `number`, `series`, `seq`, `customer`, `account`, `order`, `currency`, `notes`, `lines`, `subtotal`, `tax`, `total`, `status`, `dueDate`, `paidAt`, `paidAmount`, `refundedAmount`, `waivedAmount`, `lastPayment`, `createdAt`, `updatedAt`, `ACL`, `pendingAmount`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/erp/invoices/xWMyZ4YYGX/status" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"status":"sent"}'
```

## Entradas, salidas, ajustes y traspasos del stock, el más reciente primero {#get-admin-erp-movements}

`GET /admin/erp/movements`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Se filtran con productId, warehouseId, orderId o type, además de where.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].type`, `results[].product`, `results[].productName`, `results[].qty`, `results[].change`, `results[].from`, `results[].to`, `results[].order`, `results[].reason`, `results[].user`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/movements" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los pedidos {#get-admin-erp-orders}

`GET /admin/erp/orders`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].type`, `results[].status`, `results[].stockRun`, `results[].stockRunAt`, `results[].stockUndo`, `results[].stockBy`, `results[].customer`, `results[].supplier`, `results[].number`, `results[].series`, `results[].seq`, `results[].account`, `results[].vendor`, `results[].warehouse`, `results[].currency`, `results[].notes`, `results[].items`, `results[].subtotal`, `results[].tax`, `results[].total`, `results[].expectedAt`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/orders" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un pedido {#post-admin-erp-orders}

`POST /admin/erp/orders`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Cuerpo** (`application/json`)

| Nombre              | Tipo                         | Requerido |
| ------------------- | ---------------------------- | --------- |
| `customerId`        | `string \| null`             | No        |
| `accountId`         | `string \| null`             | No        |
| `vendorId`          | `string \| null`             | No        |
| `warehouseId`       | `string \| null`             | No        |
| `currency`          | `string`                     | No        |
| `notes`             | `string \| null`             | No        |
| `expectedAt`        | `string \| null (date-time)` | No        |
| `type`              | `"sale" \| "purchase"`       | Sí        |
| `items`             | `object[]`                   | Sí        |
| `items[].productId` | `string`                     | Sí        |
| `items[].qty`       | `number`                     | Sí        |
| `items[].price`     | `number`                     | No        |
| `items[].tax`       | `number`                     | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `type`, `status`, `stockRun`, `stockRunAt`, `stockUndo`, `stockBy`, `customer`, `supplier`, `number`, `series`, `seq`, `account`, `vendor`, `warehouse`, `currency`, `notes`, `items`, `subtotal`, `tax`, `total`, `expectedAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/erp/orders" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"type":"sale","items":[]}'
```

## Lee un pedido {#get-admin-erp-orders-objectid}

`GET /admin/erp/orders/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `status`, `stockRun`, `stockRunAt`, `stockUndo`, `stockBy`, `customer`, `supplier`, `number`, `series`, `seq`, `account`, `vendor`, `warehouse`, `currency`, `notes`, `items`, `subtotal`, `tax`, `total`, `expectedAt`, `createdAt`, `updatedAt`, `ACL`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/orders/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia un pedido {#put-admin-erp-orders-objectid}

`PUT /admin/erp/orders/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre              | Tipo                         | Requerido |
| ------------------- | ---------------------------- | --------- |
| `customerId`        | `string \| null`             | No        |
| `accountId`         | `string \| null`             | No        |
| `vendorId`          | `string \| null`             | No        |
| `warehouseId`       | `string \| null`             | No        |
| `currency`          | `string`                     | No        |
| `notes`             | `string \| null`             | No        |
| `expectedAt`        | `string \| null (date-time)` | No        |
| `items`             | `object[]`                   | No        |
| `items[].productId` | `string`                     | Sí        |
| `items[].qty`       | `number`                     | Sí        |
| `items[].price`     | `number`                     | No        |
| `items[].tax`       | `number`                     | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `status`, `stockRun`, `stockRunAt`, `stockUndo`, `stockBy`, `customer`, `supplier`, `number`, `series`, `seq`, `account`, `vendor`, `warehouse`, `currency`, `notes`, `items`, `subtotal`, `tax`, `total`, `expectedAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/erp/orders/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Cumple un pedido aprobado {#post-admin-erp-orders-objectid-fulfill}

`POST /admin/erp/orders/{objectId}/fulfill`

**Acceso:** usuario con sesión.

Cumple un pedido aprobado: una venta resta stock y una compra lo suma

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `status`, `stockRun`, `stockRunAt`, `stockUndo`, `stockBy`, `customer`, `supplier`, `number`, `series`, `seq`, `account`, `vendor`, `warehouse`, `currency`, `notes`, `items`, `subtotal`, `tax`, `total`, `expectedAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/erp/orders/xWMyZ4YYGX/fulfill" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Aprueba, devuelve a borrador o cancela un pedido {#post-admin-erp-orders-objectid-status}

`POST /admin/erp/orders/{objectId}/status`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre   | Tipo                                   | Requerido |
| -------- | -------------------------------------- | --------- |
| `status` | `"approved" \| "cancelled" \| "draft"` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `type`, `status`, `stockRun`, `stockRunAt`, `stockUndo`, `stockBy`, `customer`, `supplier`, `number`, `series`, `seq`, `account`, `vendor`, `warehouse`, `currency`, `notes`, `items`, `subtotal`, `tax`, `total`, `expectedAt`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/erp/orders/xWMyZ4YYGX/status" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"status":"approved"}'
```

## Lista los productos y su stock {#get-admin-erp-products}

`GET /admin/erp/products`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit. Con low=1, solo los que están en su mínimo o por debajo.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].sku`, `results[].name`, `results[].description`, `results[].salePrice`, `results[].costPrice`, `results[].stockQty`, `results[].stockElsewhere`, `results[].lastMovement`, `results[].minStockQty`, `results[].category`, `results[].barcode`, `results[].unit`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/products" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un producto {#post-admin-erp-products}

`POST /admin/erp/products`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Cuerpo** (`application/json`)

| Nombre        | Tipo             | Requerido |
| ------------- | ---------------- | --------- |
| `sku`         | `string`         | Sí        |
| `name`        | `string`         | Sí        |
| `description` | `string \| null` | No        |
| `salePrice`   | `number`         | Sí        |
| `costPrice`   | `number \| null` | No        |
| `minStockQty` | `number \| null` | No        |
| `category`    | `string`         | No        |
| `barcode`     | `string \| null` | No        |
| `unit`        | `string`         | No        |
| `stockQty`    | `number`         | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `sku`, `name`, `description`, `salePrice`, `costPrice`, `stockQty`, `stockElsewhere`, `lastMovement`, `minStockQty`, `category`, `barcode`, `unit`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/erp/products" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"sku":"<sku>","name":"<name>","salePrice":0}'
```

## Lee un producto {#get-admin-erp-products-objectid}

`GET /admin/erp/products/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `sku`, `name`, `description`, `salePrice`, `costPrice`, `stockQty`, `stockElsewhere`, `lastMovement`, `minStockQty`, `category`, `barcode`, `unit`, `createdAt`, `updatedAt`, `ACL`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/products/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia un producto {#put-admin-erp-products-objectid}

`PUT /admin/erp/products/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre        | Tipo             | Requerido |
| ------------- | ---------------- | --------- |
| `sku`         | `string`         | No        |
| `name`        | `string`         | No        |
| `description` | `string \| null` | No        |
| `salePrice`   | `number`         | No        |
| `costPrice`   | `number \| null` | No        |
| `minStockQty` | `number \| null` | No        |
| `category`    | `string`         | No        |
| `barcode`     | `string \| null` | No        |
| `unit`        | `string`         | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `sku`, `name`, `description`, `salePrice`, `costPrice`, `stockQty`, `stockElsewhere`, `lastMovement`, `minStockQty`, `category`, `barcode`, `unit`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/erp/products/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra un producto {#delete-admin-erp-products-objectid}

`DELETE /admin/erp/products/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/erp/products/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Suma o resta unidades de un producto, con su motivo {#post-admin-erp-products-objectid-stock}

`POST /admin/erp/products/{objectId}/stock`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre        | Tipo     | Requerido | Descripción                                 |
| ------------- | -------- | --------- | ------------------------------------------- |
| `change`      | `number` | Sí        | Unidades que entran, o salen si es negativo |
| `reason`      | `string` | Sí        |                                             |
| `warehouseId` | `string` | No        | El almacén; sin él, el principal            |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `sku`, `name`, `description`, `salePrice`, `costPrice`, `stockQty`, `stockElsewhere`, `lastMovement`, `minStockQty`, `category`, `barcode`, `unit`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/erp/products/xWMyZ4YYGX/stock" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"change":0,"reason":"<reason>"}'
```

## Pasa unidades de un producto de un almacén a otro {#post-admin-erp-products-objectid-transfer}

`POST /admin/erp/products/{objectId}/transfer`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre            | Tipo     | Requerido |
| ----------------- | -------- | --------- |
| `fromWarehouseId` | `string` | Sí        |
| `toWarehouseId`   | `string` | Sí        |
| `qty`             | `number` | Sí        |
| `reason`          | `string` | Sí        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `productId`, `stockQty`, `warehouses`, `warehouses[].product`, `warehouses[].warehouse`, `warehouses[].warehouseName`, `warehouses[].status`, `warehouses[].isDefault`, `warehouses[].quantity`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/erp/products/xWMyZ4YYGX/transfer" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"fromWarehouseId":"<fromWarehouseId>","toWarehouseId":"<toWarehouseId>","qty":0,"reason":"<reason>"}'
```

## Lo que hay de un producto en cada almacén {#get-admin-erp-products-objectid-warehouses}

`GET /admin/erp/products/{objectId}/warehouses`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].product`, `results[].warehouse`, `results[].warehouseName`, `results[].status`, `results[].isDefault`, `results[].quantity`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/products/xWMyZ4YYGX/warehouses" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las series de números de pedidos y facturas, con su siguiente número {#get-admin-erp-series}

`GET /admin/erp/series`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].kind`, `results[].name`, `results[].prefix`, `results[].start`, `results[].digits`, `results[].isDefault`, `results[].used`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `results[].last`, `results[].next`, `consecutive`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/series" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea una serie de números {#post-admin-erp-series}

`POST /admin/erp/series`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Cuerpo** (`application/json`)

| Nombre      | Tipo                                | Requerido |
| ----------- | ----------------------------------- | --------- |
| `name`      | `string`                            | Sí        |
| `prefix`    | `string`                            | Sí        |
| `start`     | `integer`                           | No        |
| `digits`    | `integer`                           | No        |
| `isDefault` | `boolean`                           | No        |
| `kind`      | `"invoice" \| "sale" \| "purchase"` | Sí        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `kind`, `name`, `prefix`, `start`, `digits`, `isDefault`, `used`, `createdAt`, `updatedAt`, `ACL`, `last`, `next`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/erp/series" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"kind":"invoice","name":"<name>","prefix":"<prefix>"}'
```

## Cambia una serie {#put-admin-erp-series-objectid}

`PUT /admin/erp/series/{objectId}`

**Acceso:** usuario con sesión.

Cambia una serie; su prefijo y su comienzo, solo antes de usarla

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre      | Tipo      | Requerido |
| ----------- | --------- | --------- |
| `name`      | `string`  | No        |
| `prefix`    | `string`  | No        |
| `start`     | `integer` | No        |
| `digits`    | `integer` | No        |
| `isDefault` | `boolean` | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `kind`, `name`, `prefix`, `start`, `digits`, `isDefault`, `used`, `createdAt`, `updatedAt`, `ACL`, `last`, `next`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/erp/series/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Lista los proveedores {#get-admin-erp-suppliers}

`GET /admin/erp/suppliers`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].contactName`, `results[].email`, `results[].phone`, `results[].address`, `results[].taxId`, `results[].notes`, `results[].status`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/suppliers" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un proveedor {#post-admin-erp-suppliers}

`POST /admin/erp/suppliers`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Cuerpo** (`application/json`)

| Nombre        | Tipo                     | Requerido |
| ------------- | ------------------------ | --------- |
| `name`        | `string`                 | Sí        |
| `contactName` | `string \| null`         | No        |
| `email`       | `string \| null`         | No        |
| `phone`       | `string \| null`         | No        |
| `address`     | `string \| null`         | No        |
| `taxId`       | `string \| null`         | No        |
| `notes`       | `string \| null`         | No        |
| `status`      | `"active" \| "inactive"` | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `contactName`, `email`, `phone`, `address`, `taxId`, `notes`, `status`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/erp/suppliers" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

## Lee un proveedor {#get-admin-erp-suppliers-objectid}

`GET /admin/erp/suppliers/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `contactName`, `email`, `phone`, `address`, `taxId`, `notes`, `status`, `createdAt`, `updatedAt`, `ACL`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/suppliers/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia un proveedor {#put-admin-erp-suppliers-objectid}

`PUT /admin/erp/suppliers/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre        | Tipo                     | Requerido |
| ------------- | ------------------------ | --------- |
| `name`        | `string`                 | No        |
| `contactName` | `string \| null`         | No        |
| `email`       | `string \| null`         | No        |
| `phone`       | `string \| null`         | No        |
| `address`     | `string \| null`         | No        |
| `taxId`       | `string \| null`         | No        |
| `notes`       | `string \| null`         | No        |
| `status`      | `"active" \| "inactive"` | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `contactName`, `email`, `phone`, `address`, `taxId`, `notes`, `status`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/erp/suppliers/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra un proveedor {#delete-admin-erp-suppliers-objectid}

`DELETE /admin/erp/suppliers/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/erp/suppliers/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los almacenes {#get-admin-erp-warehouses}

`GET /admin/erp/warehouses`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`, `results[].code`, `results[].address`, `results[].manager`, `results[].status`, `results[].isDefault`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/warehouses" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un almacén {#post-admin-erp-warehouses}

`POST /admin/erp/warehouses`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Cuerpo** (`application/json`)

| Nombre    | Tipo                     | Requerido |
| --------- | ------------------------ | --------- |
| `name`    | `string`                 | Sí        |
| `code`    | `string \| null`         | No        |
| `address` | `string \| null`         | No        |
| `status`  | `"active" \| "inactive"` | No        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `name`, `code`, `address`, `manager`, `status`, `isDefault`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/erp/warehouses" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

## Lee un almacén {#get-admin-erp-warehouses-objectid}

`GET /admin/erp/warehouses/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `code`, `address`, `manager`, `status`, `isDefault`, `createdAt`, `updatedAt`, `ACL`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/warehouses/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia un almacén {#put-admin-erp-warehouses-objectid}

`PUT /admin/erp/warehouses/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso erp:manage (RBAC). Ejecuta la pieza erp y deja un registro en ERP_Audit.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre    | Tipo                     | Requerido |
| --------- | ------------------------ | --------- |
| `name`    | `string`                 | No        |
| `code`    | `string \| null`         | No        |
| `address` | `string \| null`         | No        |
| `status`  | `"active" \| "inactive"` | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `name`, `code`, `address`, `manager`, `status`, `isDefault`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/erp/warehouses/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Los productos que hay en un almacén {#get-admin-erp-warehouses-objectid-stock}

`GET /admin/erp/warehouses/{objectId}/stock`

**Acceso:** usuario con sesión.

Con el permiso erp:read (RBAC). Acepta where, order, limit, skip y count, sobre los campos del producto.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].productId`, `results[].sku`, `results[].name`, `results[].unit`, `results[].quantity`, `results[].total`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/erp/warehouses/xWMyZ4YYGX/stock" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las licencias {#get-admin-licenses}

`GET /admin/licenses`

**Acceso:** usuario con sesión.

Con el permiso licenses:read (RBAC); ejecuta GET /licenses.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].tenantId`, `results[].app`, `results[].plan`, `results[].limits`, `results[].unlimited`, `results[].status`, `results[].startsAt`, `results[].expiresAt`, `results[].graceDays`, `results[].subscriptionId`, `results[].createdAt`, `names`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/licenses" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Da una licencia {#post-admin-licenses}

`POST /admin/licenses`

**Acceso:** usuario con sesión.

Con el permiso licenses:manage (RBAC); ejecuta POST /licenses.

**Cuerpo** (`application/json`)

| Nombre           | Tipo                                   | Requerido | Descripción                                                               |
| ---------------- | -------------------------------------- | --------- | ------------------------------------------------------------------------- |
| `tenantId`       | `string`                               | Sí        |                                                                           |
| `app`            | `string`                               | Sí        |                                                                           |
| `plan`           | `string`                               | Sí        |                                                                           |
| `limits`         | `object`                               | No        | Cada límite con su número (null lo quita) y los ajustes propios de la app |
| `unlimited`      | `boolean`                              | No        |                                                                           |
| `status`         | `"active" \| "suspended" \| "revoked"` | No        |                                                                           |
| `startsAt`       | `string \| null (date-time)`           | No        | null la quita                                                             |
| `expiresAt`      | `string \| null (date-time)`           | No        | null la quita                                                             |
| `graceDays`      | `integer \| null`                      | No        | Días que sigue valiendo después de expiresAt (90 como mucho)              |
| `subscriptionId` | `string \| null`                       | No        | La suscripción que la paga; null deja de seguirla                         |

**Respuestas**

- `201`: creado. Campos: `objectId`, `tenantId`, `app`, `plan`, `limits`, `unlimited`, `status`, `startsAt`, `expiresAt`, `graceDays`, `subscriptionId`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/licenses" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"tenantId":"<tenantId>","app":"<app>","plan":"<plan>"}'
```

## Cambia, suspende o revoca una licencia {#put-admin-licenses-id}

`PUT /admin/licenses/{id}`

**Acceso:** usuario con sesión.

Con el permiso licenses:manage (RBAC); ejecuta PUT /licenses/:id.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `id`   | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre           | Tipo                                   | Requerido | Descripción                                                               |
| ---------------- | -------------------------------------- | --------- | ------------------------------------------------------------------------- |
| `plan`           | `string`                               | No        |                                                                           |
| `limits`         | `object`                               | No        | Cada límite con su número (null lo quita) y los ajustes propios de la app |
| `unlimited`      | `boolean`                              | No        |                                                                           |
| `status`         | `"active" \| "suspended" \| "revoked"` | No        |                                                                           |
| `startsAt`       | `string \| null (date-time)`           | No        | null la quita                                                             |
| `expiresAt`      | `string \| null (date-time)`           | No        | null la quita                                                             |
| `graceDays`      | `integer \| null`                      | No        | Días que sigue valiendo después de expiresAt (90 como mucho)              |
| `subscriptionId` | `string \| null`                       | No        | La suscripción que la paga; null deja de seguirla                         |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `tenantId`, `app`, `plan`, `limits`, `unlimited`, `status`, `startsAt`, `expiresAt`, `graceDays`, `subscriptionId`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/licenses/<id>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Lista las micro-apps y sus planes {#get-admin-licenses-apps}

`GET /admin/licenses/apps`

**Acceso:** usuario con sesión.

Con el permiso licenses:read (RBAC); ejecuta GET /licenses/apps.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].id`, `results[].functions`, `results[].limitsSchema`, `results[].plans`, `results[].declaredPlans`, `results[].overrides`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/licenses/apps" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee el registro del servidor {#get-admin-logs}

`GET /admin/logs`

**Acceso:** usuario con sesión.

Con el permiso logs:read (RBAC). De lo más nuevo a lo más antiguo. level (el mínimo), search, since, until, limit y skip. stored: si es de todas las réplicas (logs.store); si no, son las últimas mil líneas del proceso que responde.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].id`, `results[].timestamp`, `results[].level`, `results[].message`, `results[].service`, `count`, `stored`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/logs" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Quién soy {#get-admin-me}

`GET /admin/me`

**Acceso:** usuario con sesión.

Quién soy: mis roles y mis permisos efectivos

Para cualquier sesión de usuario (nunca una API key); superadmin → ["\*"]. pieces: las piezas encendidas que tienen rutas.

**Respuestas**

- `200`: correcto. Campos: `userId`, `username`, `email`, `roles`, `permissions`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/me" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee un plan {#get-admin-plans-app-plan}

`GET /admin/plans/{app}/{plan}`

**Acceso:** usuario con sesión.

Lee un plan: declarado, cambio del operador, efectivo y clientes afectados

Con el permiso licenses:read (RBAC); ejecuta GET /plans/:app/:plan.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `app`  | ruta | `string` | Sí        |
| `plan` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `app`, `plan`, `declared`, `override`, `limits`, `affected`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/plans/<app>/<plan>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia los límites de un plan {#put-admin-plans-app-plan}

`PUT /admin/plans/{app}/{plan}`

**Acceso:** usuario con sesión.

Con el permiso plans:manage (RBAC); ejecuta PUT /plans/:app/:plan.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `app`  | ruta | `string` | Sí        |
| `plan` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido | Descripción                                                               |
| -------- | -------- | --------- | ------------------------------------------------------------------------- |
| `limits` | `object` | Sí        | Cada límite con su número (null lo quita) y los ajustes propios de la app |

**Respuestas**

- `200`: correcto. Campos: `app`, `plan`, `declared`, `override`, `limits`, `affected`, `before`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/plans/<app>/<plan>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"limits":{}}'
```

## Devuelve un plan a lo declarado {#delete-admin-plans-app-plan}

`DELETE /admin/plans/{app}/{plan}`

**Acceso:** usuario con sesión.

Con el permiso plans:manage (RBAC); ejecuta DELETE /plans/:app/:plan.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `app`  | ruta | `string` | Sí        |
| `plan` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `app`, `plan`, `declared`, `override`, `limits`, `affected`, `before`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/plans/<app>/<plan>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los avisos enviados a los móviles {#get-admin-push}

`GET /admin/push`

**Acceso:** usuario con sesión.

Con el permiso push:read (RBAC). available: si hay ahora con qué entregarlos (engine-push).

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].title`, `results[].message`, `results[].status`, `results[].to`, `results[].audience`, `results[].pushTime`, `results[].count`, `results[].numSent`, `results[].numFailed`, `results[].errors`, `results[].errors[].error`, `results[].errors[].count`, `results[].errorMessage`, `results[].createdAt`, `count`, `available`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/push" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Envía o programa un aviso a los móviles {#post-admin-push}

`POST /admin/push`

**Acceso:** usuario con sesión.

Con el permiso push:send (RBAC). A todos (everyone: true) o a una audiencia guardada (audienceId). requestId: el mismo dos veces es un 409, para que un doble envío no lo repita.

**Cuerpo** (`application/json`)

| Nombre       | Tipo                 | Requerido |
| ------------ | -------------------- | --------- |
| `title`      | `string`             | No        |
| `message`    | `string`             | Sí        |
| `audienceId` | `string`             | No        |
| `everyone`   | `boolean`            | No        |
| `sendAt`     | `string (date-time)` | No        |
| `requestId`  | `string`             | Sí        |

No admite otros campos.

**Respuestas**

- `201`: creado. Campos: `objectId`, `status`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/push" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"message":"<message>","requestId":"<requestId>"}'
```

## Cancela un aviso programado que no ha salido {#delete-admin-push-objectid}

`DELETE /admin/push/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso push:send (RBAC). superadmin nunca.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/push/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las audiencias guardadas {#get-admin-push-audiences}

`GET /admin/push/audiences`

**Acceso:** usuario con sesión.

Con el permiso push:read (RBAC). Su nombre. La consulta de cada una se cambia con la master key.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].name`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/push/audiences" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## A cuántos móviles llegaría un aviso {#get-admin-push-reach}

`GET /admin/push/reach`

**Acceso:** usuario con sesión.

Con el permiso push:send (RBAC). everyone=1 o audienceId.

**Respuestas**

- `200`: correcto. Campos: `devices`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/push/reach" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los roles, sus permisos y sus usuarios {#get-admin-roles}

`GET /admin/roles`

**Acceso:** usuario con sesión.

Con el permiso roles:read (RBAC). superadmin nunca se gestiona. Con users=0, cuánta gente tiene cada rol (people), qué da en total (effective) y si puedes cambiarlo (manageable), en lugar de su gente.

**Respuestas**

- `200`: correcto. Campos: `roles`, `permissions`, `permissions[].name`, `permissions[].description`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/roles" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un rol personalizado {#post-admin-roles}

`POST /admin/roles`

**Acceso:** usuario con sesión.

Con el permiso roles:manage (RBAC). superadmin nunca.

**Cuerpo** (`application/json`)

| Nombre        | Tipo       | Requerido |
| ------------- | ---------- | --------- |
| `name`        | `string`   | Sí        |
| `description` | `string`   | No        |
| `permissions` | `string[]` | No        |

**Respuestas**

- `201`: creado. Campos: `name`, `description`, `permissions`, `base`, `users`, `users[].objectId`, `users[].username`, `users[].email`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/roles" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

## Cambia los permisos o la descripción de un rol {#put-admin-roles-role}

`PUT /admin/roles/{role}`

**Acceso:** usuario con sesión.

Con el permiso roles:manage (RBAC). superadmin nunca.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `role` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre        | Tipo       | Requerido |
| ------------- | ---------- | --------- |
| `description` | `string`   | No        |
| `permissions` | `string[]` | No        |

**Respuestas**

- `200`: correcto. Campos: `name`, `description`, `permissions`, `base`, `users`, `users[].objectId`, `users[].username`, `users[].email`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/roles/<role>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Borra un rol personalizado {#delete-admin-roles-role}

`DELETE /admin/roles/{role}`

**Acceso:** usuario con sesión.

Con el permiso roles:manage (RBAC). superadmin nunca.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `role` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `ok`, `role`, `userId`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/roles/<role>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Quién tiene un rol, por páginas {#get-admin-roles-role-users}

`GET /admin/roles/{role}/users`

**Acceso:** usuario con sesión.

Con el permiso roles:read (RBAC). q (nombre o email), limit (100 como mucho), skip y count=1. Solo quien lo tiene directamente, no por otro rol.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `role` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].username`, `results[].email`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/roles/<role>/users" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Da un rol a un usuario {#post-admin-roles-role-users}

`POST /admin/roles/{role}/users`

**Acceso:** usuario con sesión.

Con el permiso roles:manage (RBAC). superadmin nunca.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `role` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido |
| -------- | -------- | --------- |
| `userId` | `string` | Sí        |

**Respuestas**

- `201`: creado. Campos: `ok`, `role`, `userId`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/roles/<role>/users" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"userId":"<userId>"}'
```

## Quita un rol a un usuario {#delete-admin-roles-role-users-userid}

`DELETE /admin/roles/{role}/users/{userId}`

**Acceso:** usuario con sesión.

Con el permiso roles:manage (RBAC). superadmin nunca.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido | Descripción            |
| -------- | ---- | -------- | --------- | ---------------------- |
| `role`   | ruta | `string` | Sí        |                        |
| `userId` | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`, `role`, `userId`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/roles/<role>/users/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cómo está el servidor {#get-admin-system}

`GET /admin/system`

**Acceso:** usuario con sesión.

Con el permiso system:read (RBAC). checks: lo que necesita para trabajar (la base de datos y, si es externa, la caché), con lo que tarda. startedAt es del proceso que responde; runsFailed, los jobs que fallaron en las últimas 24 horas.

**Respuestas**

- `200`: correcto. Campos: `status`, `version`, `startedAt`, `checks`, `checks[].name`, `checks[].ok`, `checks[].latencyMs`, `checks[].error`, `jobs`, `runsFailed`, `logsStored`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/system" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los trabajos en segundo plano {#get-admin-system-jobs}

`GET /admin/system/jobs`

**Acceso:** usuario con sesión.

Con el permiso system:read (RBAC). Del más nuevo al más antiguo. status, limit y skip. Sin los datos que lleva cada uno ni lo que devolvió.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].jobId`, `results[].type`, `results[].status`, `results[].attempts`, `results[].maxAttempts`, `results[].error`, `results[].nextAttemptAt`, `results[].finishedAt`, `results[].createdAt`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/system/jobs" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Reintenta un trabajo que falló {#post-admin-system-jobs-jobid-retry}

`POST /admin/system/jobs/{jobId}/retry`

**Acceso:** usuario con sesión.

Con el permiso system:manage (RBAC). Con sus intentos a cero. Solo uno que falló.

**Parámetros**

| Nombre  | En   | Tipo     | Requerido |
| ------- | ---- | -------- | --------- |
| `jobId` | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `jobId`, `type`, `status`, `attempts`, `maxAttempts`, `error`, `nextAttemptAt`, `finishedAt`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/system/jobs/<jobId>/retry" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista las veces que se han ejecutado los trabajos programados {#get-admin-system-runs}

`GET /admin/system/runs`

**Acceso:** usuario con sesión.

Con el permiso system:read (RBAC). Los lanzados por su horario, a mano o por la API. job, status, limit y skip. Sin sus parámetros.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].job`, `results[].status`, `results[].source`, `results[].message`, `results[].startedAt`, `results[].finishedAt`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/system/runs" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los trabajos programados {#get-admin-system-schedules}

`GET /admin/system/schedules`

**Acceso:** usuario con sesión.

Con el permiso system:read (RBAC). Los de Cloud Code y los guardados con la master key (1000 como mucho), sin sus parámetros.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].job`, `results[].description`, `results[].source`, `results[].enabled`, `results[].cron`, `results[].timezone`, `results[].repeatMinutes`, `results[].nextRunAt`, `results[].lastRunAt`, `results[].error`, `results[].runnable`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/system/schedules" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lanza ya un trabajo programado {#post-admin-system-schedules-objectid-run}

`POST /admin/system/schedules/{objectId}/run`

**Acceso:** usuario con sesión.

Con el permiso system:manage (RBAC). No mueve su próxima vez. Uno por cliente no se lanza así: 142.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `runId`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/system/schedules/xWMyZ4YYGX/run" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Qué ha respondido el servidor desde que arrancó {#get-admin-system-traffic}

`GET /admin/system/traffic`

**Acceso:** usuario con sesión.

Con el permiso system:read (RBAC). En memoria y del proceso que responde: con varias réplicas, cada una tiene lo suyo. order: requests, failed (solo las que han fallado) o slow. refused son los 4xx y failed, los 5xx. La historia, con /metrics y Prometheus.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].method`, `results[].route`, `results[].requests`, `results[].refused`, `results[].failed`, `results[].averageMs`, `count`, `since`, `total`, `total.requests`, `total.refused`, `total.failed`, `total.averageMs`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/system/traffic" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los clientes {#get-admin-tenants}

`GET /admin/tenants`

**Acceso:** usuario con sesión.

Con el permiso tenants:read (RBAC); ejecuta GET /tenants.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].tenantId`, `results[].name`, `results[].status`, `results[].oauth`, `results[].oauth.issuer`, `results[].oauth.audience`, `results[].oauth.scopes`, `results[].oauth.claims`, `results[].oauth.claims.teams`, `results[].oauth.claims.roles`, `results[].metadata`, `results[].createdAt`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/tenants" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea un cliente {#post-admin-tenants}

`POST /admin/tenants`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta POST /tenants.

**Cuerpo** (`application/json`)

| Nombre               | Tipo                      | Requerido | Descripción                           |
| -------------------- | ------------------------- | --------- | ------------------------------------- |
| `tenantId`           | `string`                  | Sí        |                                       |
| `name`               | `string`                  | Sí        |                                       |
| `status`             | `"active" \| "suspended"` | No        |                                       |
| `oauth`              | `object`                  | No        |                                       |
| `oauth.issuer`       | `string`                  | Sí        | El proveedor de identidad del cliente |
| `oauth.audience`     | `string`                  | No        |                                       |
| `oauth.scopes`       | `string[]`                | No        |                                       |
| `oauth.claims`       | `object`                  | No        |                                       |
| `oauth.claims.teams` | `string`                  | No        |                                       |
| `oauth.claims.roles` | `string`                  | No        |                                       |
| `metadata`           | `object`                  | No        |                                       |

**Respuestas**

- `201`: creado. Campos: `tenantId`, `name`, `status`, `oauth`, `oauth.issuer`, `oauth.audience`, `oauth.scopes`, `oauth.claims`, `oauth.claims.teams`, `oauth.claims.roles`, `metadata`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/tenants" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"tenantId":"<tenantId>","name":"<name>"}'
```

## Lee un cliente {#get-admin-tenants-tenantid}

`GET /admin/tenants/{tenantId}`

**Acceso:** usuario con sesión.

Con el permiso tenants:read (RBAC); ejecuta GET /tenants/:tenantId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `tenantId`, `name`, `status`, `oauth`, `oauth.issuer`, `oauth.audience`, `oauth.scopes`, `oauth.claims`, `oauth.claims.teams`, `oauth.claims.roles`, `metadata`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/tenants/<tenantId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia o suspende un cliente {#put-admin-tenants-tenantid}

`PUT /admin/tenants/{tenantId}`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta PUT /tenants/:tenantId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre               | Tipo                      | Requerido | Descripción                           |
| -------------------- | ------------------------- | --------- | ------------------------------------- |
| `name`               | `string`                  | No        |                                       |
| `status`             | `"active" \| "suspended"` | No        |                                       |
| `oauth`              | `object`                  | No        |                                       |
| `oauth.issuer`       | `string`                  | Sí        | El proveedor de identidad del cliente |
| `oauth.audience`     | `string`                  | No        |                                       |
| `oauth.scopes`       | `string[]`                | No        |                                       |
| `oauth.claims`       | `object`                  | No        |                                       |
| `oauth.claims.teams` | `string`                  | No        |                                       |
| `oauth.claims.roles` | `string`                  | No        |                                       |
| `metadata`           | `object`                  | No        |                                       |

**Respuestas**

- `200`: correcto. Campos: `tenantId`, `name`, `status`, `oauth`, `oauth.issuer`, `oauth.audience`, `oauth.scopes`, `oauth.claims`, `oauth.claims.teams`, `oauth.claims.roles`, `metadata`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/tenants/<tenantId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Lee el servicio de IA de un cliente, sin su clave {#get-admin-tenants-tenantid-ai}

`GET /admin/tenants/{tenantId}/ai`

**Acceso:** usuario con sesión.

Con el permiso tenants:read (RBAC); ejecuta GET /ai/tenants/:tenantId/connection.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `tenantId`, `service`, `model`, `baseURL`, `limits`, `limits.rpm`, `limits.tpm`, `limits.rpd`, `hasKey`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/tenants/<tenantId>/ai" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Guarda el servicio de IA de un cliente {#put-admin-tenants-tenantid-ai}

`PUT /admin/tenants/{tenantId}/ai`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta PUT /ai/tenants/:tenantId/connection.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre       | Tipo      | Requerido | Descripción                                   |
| ------------ | --------- | --------- | --------------------------------------------- |
| `service`    | `string`  | Sí        |                                               |
| `model`      | `string`  | Sí        |                                               |
| `key`        | `string`  | No        |                                               |
| `baseURL`    | `string`  | No        | Dirección pública https; `custom` la necesita |
| `limits`     | `object`  | No        |                                               |
| `limits.rpm` | `integer` | No        |                                               |
| `limits.tpm` | `integer` | No        |                                               |
| `limits.rpd` | `integer` | No        |                                               |

**Respuestas**

- `200`: correcto. Campos: `tenantId`, `service`, `model`, `baseURL`, `limits`, `limits.rpm`, `limits.tpm`, `limits.rpd`, `hasKey`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/tenants/<tenantId>/ai" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"service":"<service>","model":"<model>"}'
```

## Quita el servicio de IA de un cliente y su clave {#delete-admin-tenants-tenantid-ai}

`DELETE /admin/tenants/{tenantId}/ai`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta DELETE /ai/tenants/:tenantId/connection.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `removed`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/tenants/<tenantId>/ai" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee el bucket propio de un cliente, sin su clave {#get-admin-tenants-tenantid-bucket}

`GET /admin/tenants/{tenantId}/bucket`

**Acceso:** usuario con sesión.

Con el permiso tenants:read (RBAC); ejecuta GET /zen/files/tenants/:tenantId/bucket.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `tenantId`, `bucket`, `endpoint`, `region`, `pathStyle`, `hasKey`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/tenants/<tenantId>/bucket" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Guarda el bucket propio de un cliente {#put-admin-tenants-tenantid-bucket}

`PUT /admin/tenants/{tenantId}/bucket`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta PUT /zen/files/tenants/:tenantId/bucket.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre            | Tipo      | Requerido | Descripción                                  |
| ----------------- | --------- | --------- | -------------------------------------------- |
| `bucket`          | `string`  | Sí        |                                              |
| `endpoint`        | `string`  | No        | `https://host[:puerto]`; sin él, AWS S3      |
| `region`          | `string`  | No        | Obligatoria en AWS; Cloudflare R2 usa `auto` |
| `pathStyle`       | `boolean` | No        |                                              |
| `accessKeyId`     | `string`  | No        |                                              |
| `secretAccessKey` | `string`  | No        |                                              |

**Respuestas**

- `200`: correcto. Campos: `tenantId`, `bucket`, `endpoint`, `region`, `pathStyle`, `hasKey`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/tenants/<tenantId>/bucket" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"bucket":"<bucket>"}'
```

## Quita el bucket propio de un cliente y su clave {#delete-admin-tenants-tenantid-bucket}

`DELETE /admin/tenants/{tenantId}/bucket`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta DELETE /zen/files/tenants/:tenantId/bucket.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `removed`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/tenants/<tenantId>/bucket" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Borra un cliente suspendido y todos sus datos {#post-admin-tenants-tenantid-erase}

`POST /admin/tenants/{tenantId}/erase`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC). Irreversible: solo uno ya suspendido, y con su nombre en el cuerpo. Sus licencias quedan revocadas y su consumo se conserva.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre | Tipo     | Requerido | Descripción                                  |
| ------ | -------- | --------- | -------------------------------------------- |
| `name` | `string` | Sí        | El nombre del cliente, tal como está escrito |

**Respuestas**

- `200`: correcto. Campos: `tenantId`, `deleted`, `keysRevoked`, `members`, `shred`, `erased`, `remaining`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/tenants/<tenantId>/erase" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"<name>"}'
```

## Lista las invitaciones pendientes de un cliente {#get-admin-tenants-tenantid-invitations}

`GET /admin/tenants/{tenantId}/invitations`

**Acceso:** usuario con sesión.

Con el permiso tenants:read (RBAC); ejecuta GET /t/:tenantId/invitations.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].invitationId`, `results[].email`, `results[].role`, `results[].expiresAt`, `results[].invitedBy`, `results[].createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/tenants/<tenantId>/invitations" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Invita a alguien a un cliente por su email {#post-admin-tenants-tenantid-invitations}

`POST /admin/tenants/{tenantId}/invitations`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta POST /t/:tenantId/members.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido | Descripción                       |
| -------- | -------- | --------- | --------------------------------- |
| `email`  | `string` | No        | A quién se invita                 |
| `userId` | `string` | No        | Con la master key, sin invitación |
| `role`   | `string` | No        |                                   |

**Respuestas**

- `201`: creado. Campos: `userId`, `role`.
- `202`: aceptado. Campos: `invitationId`, `role`, `expiresAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/tenants/<tenantId>/invitations" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Revoca una invitación de un cliente {#delete-admin-tenants-tenantid-invitations-invitationid}

`DELETE /admin/tenants/{tenantId}/invitations/{invitationId}`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta DELETE /t/:tenantId/invitations/:invitationId.

**Parámetros**

| Nombre         | En   | Tipo     | Requerido |
| -------------- | ---- | -------- | --------- |
| `tenantId`     | ruta | `string` | Sí        |
| `invitationId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/tenants/<tenantId>/invitations/<invitationId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los usuarios de un cliente {#get-admin-tenants-tenantid-members}

`GET /admin/tenants/{tenantId}/members`

**Acceso:** usuario con sesión.

Con el permiso tenants:read (RBAC); ejecuta GET /tenants/:tenantId/members.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].userId`, `results[].role`, `results[].accepted`, `results[].createdAt`, `results[].username`, `results[].email`, `results[].missing`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/tenants/<tenantId>/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Añade un usuario a un cliente {#post-admin-tenants-tenantid-members}

`POST /admin/tenants/{tenantId}/members`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta POST /tenants/:tenantId/members.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `tenantId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre   | Tipo     | Requerido |
| -------- | -------- | --------- |
| `userId` | `string` | Sí        |
| `role`   | `string` | No        |

**Respuestas**

- `201`: creado. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/tenants/<tenantId>/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"userId":"<userId>"}'
```

## Cambia el rol de un usuario en un cliente {#put-admin-tenants-tenantid-members-userid}

`PUT /admin/tenants/{tenantId}/members/{userId}`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta PUT /t/:tenantId/members/:userId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `tenantId` | ruta | `string` | Sí        |                        |
| `userId`   | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre | Tipo     | Requerido |
| ------ | -------- | --------- |
| `role` | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `userId`, `role`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/tenants/<tenantId>/members/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"role":"<role>"}'
```

## Quita un usuario de un cliente {#delete-admin-tenants-tenantid-members-userid}

`DELETE /admin/tenants/{tenantId}/members/{userId}`

**Acceso:** usuario con sesión.

Con el permiso tenants:manage (RBAC); ejecuta DELETE /tenants/:tenantId/members/:userId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `tenantId` | ruta | `string` | Sí        |                        |
| `userId`   | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/tenants/<tenantId>/members/uWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Consumo por cliente y micro-app {#get-admin-usage}

`GET /admin/usage`

**Acceso:** usuario con sesión.

Con el permiso usage:read (RBAC); ejecuta GET /metering/usage.

**Respuestas**

- `200`: correcto. Campos: `month`, `tenantId`, `totals`, `totals.ok`, `totals.error`, `totals.denied`, `totals.billable`, `totals.operator`, `byTenant`, `names`, `byMicroApp`, `bySubject`, `byOperation`, `byDay`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/usage" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Consumo en CSV, para facturar {#get-admin-usage-csv}

`GET /admin/usage.csv`

**Acceso:** usuario con sesión.

Con el permiso usage:read (RBAC); ejecuta GET /metering/usage.csv.

**Respuestas**

- `200`: correcto. `text/csv`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/usage.csv" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los usuarios, y con q los busca por su nombre o su email {#get-admin-users}

`GET /admin/users`

**Acceso:** usuario con sesión.

Con el permiso users:read (RBAC); ejecuta GET /classes/:className.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].createdAt`, `results[].updatedAt`, `results[].ACL`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/users" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Crea la cuenta de otra persona y le manda el enlace para su contraseña {#post-admin-users}

`POST /admin/users`

**Acceso:** usuario con sesión.

Con el permiso accounts:manage (RBAC); ejecuta POST /account/users.

**Cuerpo** (`application/json`)

| Nombre     | Tipo     | Requerido |
| ---------- | -------- | --------- |
| `email`    | `string` | Sí        |
| `username` | `string` | No        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `email`, `emailVerified`, `username`, `disabled`, `provider`, `verifyBy`, `invited`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/users" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"email":"<email>"}'
```

## Lee un usuario {#get-admin-users-objectid}

`GET /admin/users/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso users:read (RBAC); ejecuta GET /classes/:className/:objectId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. El objeto, con los campos de su clase. Campos: `objectId`, `createdAt`, `updatedAt`, `ACL`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/users/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Borra una cuenta y lo que Zenith guarda de ella {#delete-admin-users-objectid}

`DELETE /admin/users/{objectId}`

**Acceso:** usuario con sesión.

Con el permiso accounts:manage (RBAC); ejecuta DELETE /account/users/:objectId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `deleted`, `user`, `sessions`, `installations`, `memberships`, `invitations`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/users/xWMyZ4YYGX" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Si la cuenta está bloqueada, con qué se creó y si confirmó su correo {#get-admin-users-objectid-account}

`GET /admin/users/{objectId}/account`

**Acceso:** usuario con sesión.

Con el permiso users:read (RBAC); ejecuta GET /account/users/:objectId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `email`, `emailVerified`, `username`, `disabled`, `provider`, `verifyBy`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/users/xWMyZ4YYGX/account" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Bloquea o desbloquea una cuenta {#put-admin-users-objectid-account}

`PUT /admin/users/{objectId}/account`

**Acceso:** usuario con sesión.

Con el permiso accounts:manage (RBAC); ejecuta PUT /account/users/:objectId.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Cuerpo** (`application/json`)

| Nombre     | Tipo      | Requerido |
| ---------- | --------- | --------- |
| `disabled` | `boolean` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `objectId`, `email`, `emailVerified`, `username`, `disabled`, `provider`, `verifyBy`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/users/xWMyZ4YYGX/account" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"disabled":true}'
```

## Manda otra vez el enlace para elegir la contraseña {#post-admin-users-objectid-invite}

`POST /admin/users/{objectId}/invite`

**Acceso:** usuario con sesión.

Con el permiso accounts:manage (RBAC); ejecuta POST /account/users/:objectId/invite.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/users/xWMyZ4YYGX/invite" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Sesiones abiertas de un usuario {#get-admin-users-objectid-sessions}

`GET /admin/users/{objectId}/sessions`

**Acceso:** usuario con sesión.

Con el permiso users:read (RBAC); ejecuta GET /account/users/:objectId/sessions.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].sid`, `results[].current`, `results[].clientId`, `results[].provider`, `results[].amr`, `results[].parentSid`, `results[].createdAt`, `results[].lastSeenAt`, `results[].expiresAt`, `results[].expiresAt.__type`, `results[].expiresAt.iso`, `results[].objectId`, `results[].device`, `results[].device.browser`, `results[].device.system`, `results[].installationId`, `results[].app`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/users/xWMyZ4YYGX/sessions" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cierra una sesión de un usuario {#delete-admin-users-objectid-sessions-sid}

`DELETE /admin/users/{objectId}/sessions/{sid}`

**Acceso:** usuario con sesión.

Con el permiso users:manage (RBAC); ejecuta DELETE /account/users/:objectId/sessions/:sid.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |
| `sid`      | ruta | `string` | Sí        |                        |

**Respuestas**

- `200`: correcto. Campos: `revoked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/users/xWMyZ4YYGX/sessions/<sid>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cierra todas las sesiones de un usuario {#post-admin-users-objectid-sessions-revoke}

`POST /admin/users/{objectId}/sessions/revoke`

**Acceso:** usuario con sesión.

Con el permiso users:manage (RBAC); ejecuta POST /account/users/:objectId/sessions/revoke.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido | Descripción            |
| ---------- | ---- | -------- | --------- | ---------------------- |
| `objectId` | ruta | `string` | Sí        | Ejemplo: `xWMyZ4YYGX`. |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `revoked`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/users/xWMyZ4YYGX/sessions/revoke" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Los roles de una persona y lo que puede hacer con ellos {#get-admin-users-userid-roles}

`GET /admin/users/{userId}/roles`

**Acceso:** usuario con sesión.

Con el permiso roles:read (RBAC). permissions: todo lo que le dan, también por los roles de los que hereda.

**Parámetros**

| Nombre   | En   | Tipo     | Requerido | Descripción            |
| -------- | ---- | -------- | --------- | ---------------------- |
| `userId` | ruta | `string` | Sí        | Ejemplo: `uWMyZ4YYGX`. |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].name`, `results[].description`, `results[].permissions`, `results[].base`, `results[].effective`, `results[].manageable`, `permissions`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/users/uWMyZ4YYGX/roles" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los procesos {#get-admin-workflows}

`GET /admin/workflows`

**Acceso:** usuario con sesión.

Lista los procesos (workflows)

Con el permiso automation:read (RBAC). Por nombre, 1000 como mucho. No dice las URL ni los datos de sus pasos.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].name`, `results[].description`, `results[].enabled`, `results[].trigger`, `results[].trigger.type`, `results[].trigger.eventName`, `results[].trigger.schedule`, `results[].trigger.timezone`, `results[].steps`, `results[].runnable`, `results[].nextRunAt`, `results[].updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/workflows" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lee un proceso {#get-admin-workflows-name}

`GET /admin/workflows/{name}`

**Acceso:** usuario con sesión.

Con el permiso automation:read (RBAC). No dice las URL ni los datos de sus pasos.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `name`, `description`, `enabled`, `trigger`, `trigger.type`, `trigger.eventName`, `trigger.schedule`, `trigger.timezone`, `steps`, `runnable`, `nextRunAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/workflows/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Enciende o apaga un proceso {#put-admin-workflows-name}

`PUT /admin/workflows/{name}`

**Acceso:** usuario con sesión.

Con el permiso automation:manage (RBAC). Los pasos se cambian con la master key.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre    | Tipo      | Requerido |
| --------- | --------- | --------- |
| `enabled` | `boolean` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `name`, `description`, `enabled`, `trigger`, `trigger.type`, `trigger.eventName`, `trigger.schedule`, `trigger.timezone`, `steps`, `runnable`, `nextRunAt`, `updatedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/workflows/<name>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"enabled":true}'
```

## Lanza un proceso a mano {#post-admin-workflows-name-run}

`POST /admin/workflows/{name}/run`

**Acceso:** usuario con sesión.

Con el permiso automation:manage (RBAC). Solo los de disparo manual o con horario. Responde la ejecución tras su primer intento.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `trigger`, `trigger.type`, `status`, `steps`, `steps[].action`, `steps[].skipped`, `steps[].error`, `stoppedAt`, `attempts`, `error`, `nextAttemptAt`, `completedAt`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/workflows/<name>/run" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Historial de un proceso {#get-admin-workflows-name-runs}

`GET /admin/workflows/{name}/runs`

**Acceso:** usuario con sesión.

Con el permiso automation:read (RBAC). status, limit y skip. Sin los datos de entrada ni lo que devolvió cada paso.

**Parámetros**

| Nombre | En   | Tipo     | Requerido |
| ------ | ---- | -------- | --------- |
| `name` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].trigger`, `results[].trigger.type`, `results[].status`, `results[].steps`, `results[].steps[].action`, `results[].steps[].skipped`, `results[].steps[].error`, `results[].stoppedAt`, `results[].attempts`, `results[].error`, `results[].nextAttemptAt`, `results[].completedAt`, `results[].createdAt`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/workflows/<name>/runs" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Reintenta una ejecución fallida {#post-admin-workflows-name-runs-runid-retry}

`POST /admin/workflows/{name}/runs/{runId}/retry`

**Acceso:** usuario con sesión.

Con el permiso automation:manage (RBAC). Desde el paso que falló.

**Parámetros**

| Nombre  | En   | Tipo     | Requerido |
| ------- | ---- | -------- | --------- |
| `name`  | ruta | `string` | Sí        |
| `runId` | ruta | `string` | Sí        |

No lee cuerpo.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `trigger`, `trigger.type`, `status`, `steps`, `steps[].action`, `steps[].skipped`, `steps[].error`, `stoppedAt`, `attempts`, `error`, `nextAttemptAt`, `completedAt`, `createdAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/workflows/<name>/runs/<runId>/retry" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los espacios de trabajo {#get-admin-workspaces}

`GET /admin/workspaces`

**Acceso:** usuario con sesión.

Con el permiso workspaces:read (RBAC). Los que tienen algún miembro, por su nombre. Necesita una base de datos con agregación (MongoDB).

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].workspaceId`, `results[].members`, `results[].admins`, `count`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/workspaces" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Las invitaciones pendientes de un espacio de trabajo {#get-admin-workspaces-workspaceid-invitations}

`GET /admin/workspaces/{workspaceId}/invitations`

**Acceso:** usuario con sesión.

Con el permiso workspaces:read (RBAC). superadmin nunca.

**Parámetros**

| Nombre        | En   | Tipo     | Requerido |
| ------------- | ---- | -------- | --------- |
| `workspaceId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].email`, `results[].role`, `results[].expiresAt`, `results[].invitedBy`, `results[].createdAt`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/workspaces/<workspaceId>/invitations" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Lista los miembros de un espacio de trabajo {#get-admin-workspaces-workspaceid-members}

`GET /admin/workspaces/{workspaceId}/members`

**Acceso:** usuario con sesión.

Con el permiso workspaces:read (RBAC). superadmin nunca.

**Parámetros**

| Nombre        | En   | Tipo     | Requerido |
| ------------- | ---- | -------- | --------- |
| `workspaceId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].user`, `results[].role`, `results[].status`, `results[].joinedAt`, `count`, `names`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/workspaces/<workspaceId>/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Añade a una persona a un espacio de trabajo {#post-admin-workspaces-workspaceid-members}

`POST /admin/workspaces/{workspaceId}/members`

**Acceso:** usuario con sesión.

Con el permiso workspaces:manage (RBAC). Sin invitación: entra ya. 409 si ya es miembro.

**Parámetros**

| Nombre        | En   | Tipo     | Requerido |
| ------------- | ---- | -------- | --------- |
| `workspaceId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre   | Tipo                             | Requerido |
| -------- | -------------------------------- | --------- |
| `userId` | `string`                         | Sí        |
| `role`   | `"admin" \| "member" \| "guest"` | Sí        |

**Respuestas**

- `201`: creado. Campos: `objectId`, `user`, `role`, `status`, `joinedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X POST "http://localhost:1409/admin/workspaces/<workspaceId>/members" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"userId":"<userId>","role":"admin"}'
```

## Anula una invitación pendiente {#delete-admin-workspaces-invitations-invitationid}

`DELETE /admin/workspaces/invitations/{invitationId}`

**Acceso:** usuario con sesión.

Con el permiso workspaces:manage (RBAC). superadmin nunca.

**Parámetros**

| Nombre         | En   | Tipo     | Requerido |
| -------------- | ---- | -------- | --------- |
| `invitationId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/workspaces/invitations/<invitationId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Cambia el papel o el estado de un miembro {#put-admin-workspaces-members-memberid}

`PUT /admin/workspaces/members/{memberId}`

**Acceso:** usuario con sesión.

Con el permiso workspaces:manage (RBAC). 409 si dejaría el espacio sin ningún administrador activo.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `memberId` | ruta | `string` | Sí        |

**Cuerpo** (`application/json`)

| Nombre   | Tipo                                    | Requerido |
| -------- | --------------------------------------- | --------- |
| `role`   | `"admin" \| "member" \| "guest"`        | No        |
| `status` | `"active" \| "inactive" \| "suspended"` | No        |

No admite otros campos.

**Respuestas**

- `200`: correcto. Campos: `objectId`, `user`, `role`, `status`, `joinedAt`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X PUT "http://localhost:1409/admin/workspaces/members/<memberId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'
```

## Quita a un miembro de su espacio de trabajo {#delete-admin-workspaces-members-memberid}

`DELETE /admin/workspaces/members/{memberId}`

**Acceso:** usuario con sesión.

Con el permiso workspaces:manage (RBAC). 409 si es el último administrador activo.

**Parámetros**

| Nombre     | En   | Tipo     | Requerido |
| ---------- | ---- | -------- | --------- |
| `memberId` | ruta | `string` | Sí        |

**Respuestas**

- `200`: correcto. Campos: `ok`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl -X DELETE "http://localhost:1409/admin/workspaces/members/<memberId>" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```

## Busca a quién añadir, por su nombre o su email {#get-admin-workspaces-people}

`GET /admin/workspaces/people`

**Acceso:** usuario con sesión.

Con el permiso workspaces:manage (RBAC). Los 20 primeros: solo su identificador, su nombre y su email.

**Respuestas**

- `200`: correcto. Campos: `results`, `results[].objectId`, `results[].username`, `results[].email`.
- Errores: `400`, `401`, `403`, `404`, `429`, `500`, con el cuerpo `{ "code", "error" }` ([códigos de error](../users/18-errores.md)).

```bash
curl "http://localhost:1409/admin/workspaces/people" \
  -H "X-Parse-Application-Id: miapp" \
  -H "X-Parse-Session-Token: $SESSION_TOKEN"
```
